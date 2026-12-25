/**
 * Images and videos attached to a chat message, so Codaq can see what the user means ("make it look
 * like this screenshot", "here's a video of the bug").
 *
 * Upload: POST /attachments answers with a short-lived presigned PUT for one exact size and type;
 * the file goes straight to the private projects bucket under attachments/<sub>/ (7-day lifecycle).
 * Use: the WebSocket "generate" message lists attachment ids; the worker checks they belong to the
 * caller and reads them:
 *   - images go to the model as image blocks (Claude and Nova read images natively);
 *   - videos are watched by Amazon Nova 2 Lite on Bedrock (straight from S3, up to 1 GB), which
 *     writes a detailed account of what happens and what is said; that text goes to the model.
 * Video understanding is billed like any model call: measured tokens × the plan's markup.
 */
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { GetTranscriptionJobCommand, StartTranscriptionJobCommand, TranscribeClient, type MediaFormat } from "@aws-sdk/client-transcribe";
import { BedrockRuntimeClient, ConverseCommand, type ContentBlock, type ImageFormat, type VideoFormat } from "@aws-sdk/client-bedrock-runtime";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { BatchGetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import type { MarkupRate } from "@codaq/core";
import { ddb, newId, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";
import { chargeUsage } from "./ledger.js";
import { DAY, hit } from "./rate.js";

const s3 = new S3Client({});
const transcribe = new TranscribeClient({});
/** Amazon Transcribe batch, standard, us-east-1: $0.024 per minute (micro-USD per second). */
const TRANSCRIBE_MICRO_PER_SECOND = 400;
const SPEECH_FORMATS: Record<string, MediaFormat> = { "video/mp4": "mp4", "video/webm": "webm" };

/**
 * What is said in a video (Nova reads the pictures; Amazon Transcribe hears the speech). Waits up
 * to ~60 s; returns null when there's no speech, the format isn't supported or it takes too long.
 */
async function videoSpeech(a: Attachment): Promise<{ text: string; seconds: number } | null> {
  const format = SPEECH_FORMATS[a.contentType];
  if (!format || a.size > ATTACHMENT_LIMITS.speechBytes) return null;
  if ((await hit("TRANSCRIBE", a.key.split("/")[1]!, DAY)) > ATTACHMENT_LIMITS.speechPerDay) return null;
  const name = `codaq-${env.stage}-att-${a.id}`;
  const outKey = `attachments/${a.key.split("/")[1]}/${a.id}.transcript.json`;
  try {
    await transcribe.send(
      new StartTranscriptionJobCommand({ TranscriptionJobName: name, Media: { MediaFileUri: `s3://${env.bucketName}/${a.key}` }, MediaFormat: format, IdentifyLanguage: true, OutputBucketName: env.bucketName, OutputKey: outKey }),
    );
  } catch (e) {
    if ((e as { name?: string }).name !== "ConflictException") return null;
  }
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    const job = (await transcribe.send(new GetTranscriptionJobCommand({ TranscriptionJobName: name }))).TranscriptionJob;
    if (job?.TranscriptionJobStatus === "FAILED") return null;
    if (job?.TranscriptionJobStatus === "COMPLETED") {
      const out = await s3.send(new GetObjectCommand({ Bucket: env.bucketName, Key: outKey }));
      const json = JSON.parse(await out.Body!.transformToString()) as { results?: { transcripts?: { transcript: string }[]; items?: { end_time?: string }[] } };
      await s3.send(new DeleteObjectCommand({ Bucket: env.bucketName, Key: outKey })).catch(() => undefined);
      const text = (json.results?.transcripts ?? []).map((t) => t.transcript).join(" ").trim();
      // Billed per second with a 15-second minimum; the last spoken word bounds the length (a long
      // silent tail is rare in what people attach).
      const lastWord = Math.max(0, ...(json.results?.items ?? []).map((i) => Number(i.end_time ?? 0)));
      const seconds = Math.max(15, Math.ceil(lastWord + 5));
      return { text, seconds };
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  return null;
}
let bedrock: BedrockRuntimeClient | null = null;

export const ATTACHMENT_LIMITS = {
  perMessage: 4,
  /** Claude accepts images up to 3.75 MB; the apps shrink photos before uploading. */
  imageBytes: 3_750_000,
  videoBytes: 200 * 1024 * 1024,
  uploadsPerDay: 200,
  /** Speech recognition is billed by length, which isn't known up front: cap what is sent to it. */
  speechBytes: 25 * 1024 * 1024,
  speechPerDay: 10,
} as const;

const IMAGE_TYPES: Record<string, ImageFormat> = { "image/png": "png", "image/jpeg": "jpeg", "image/jpg": "jpeg", "image/webp": "webp", "image/gif": "gif" };
const VIDEO_TYPES: Record<string, VideoFormat> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/x-matroska": "mkv",
  "video/3gpp": "three_gp",
  "video/mpeg": "mpeg",
};

/** Video understanding model (cross-Region profile in the US). Prices: geo in-Region rate, $ per 1M tokens. */
export const VIDEO_MODEL = "us.amazon.nova-2-lite-v1:0";
const VIDEO_PRICE = { inputPerM: 0.33, outputPerM: 2.75 };

export interface Attachment {
  id: string;
  kind: "image" | "video";
  name: string;
  contentType: string;
  size: number;
  key: string;
}

const itemKey = (sub: string, id: string) => ({ PK: `USER#${sub}`, SK: `ATTACH#${id}` });
const cleanName = (name: string) => name.replace(/[^\w .()-]/g, "_").slice(0, 80) || "file";

/** POST /attachments { name, contentType, size } → a presigned PUT (5 minutes) for exactly that file. */
export async function createUpload(sub: string, body: { name: string; contentType: string; size: number }) {
  const type = body.contentType.split(";")[0]!.trim().toLowerCase();
  const kind = IMAGE_TYPES[type] ? "image" : VIDEO_TYPES[type] ? "video" : null;
  if (!kind) throw new HttpError(400, "UNSUPPORTED_FILE", "Attach a photo (PNG, JPEG, WebP, GIF) or a video (MP4, MOV, WebM).");
  const max = kind === "image" ? ATTACHMENT_LIMITS.imageBytes : ATTACHMENT_LIMITS.videoBytes;
  if (!Number.isInteger(body.size) || body.size < 100) throw new HttpError(400, "EMPTY_FILE", "That file is empty.");
  if (body.size > max) throw new HttpError(413, "FILE_TOO_LARGE", kind === "image" ? "Images can be up to 3.7 MB." : "Videos can be up to 200 MB.");
  if ((await hit("ATTACH", sub, DAY)) > ATTACHMENT_LIMITS.uploadsPerDay) throw new HttpError(429, "ATTACH_LIMIT", "You've attached a lot of files today. Try again tomorrow.");
  const id = newId();
  const ext = kind === "image" ? IMAGE_TYPES[type]! : VIDEO_TYPES[type]!.replace("three_gp", "3gp");
  const key = `attachments/${sub}/${id}.${ext}`;
  const item: Attachment & Record<string, unknown> = { ...itemKey(sub, id), id, kind, name: cleanName(body.name), contentType: type, size: body.size, key, createdAt: nowIso(), ttl: ttlIn((7 * DAY) / 1000) };
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: item }));
  const uploadUrl = await getSignedUrl(s3, new PutObjectCommand({ Bucket: env.bucketName, Key: key, ContentType: type, ContentLength: body.size }), { expiresIn: 300 });
  return { id, kind, uploadUrl, headers: { "content-type": type } };
}

/** The caller's attachments by id, checked to exist in S3 with the declared size. Unknown ids are refused. */
export async function resolveAttachments(sub: string, ids: string[]): Promise<Attachment[]> {
  const unique = [...new Set(ids)].slice(0, ATTACHMENT_LIMITS.perMessage);
  if (!unique.length) return [];
  const res = await ddb.send(new BatchGetCommand({ RequestItems: { [env.tableName]: { Keys: unique.map((id) => itemKey(sub, id)) } } }));
  const items = (res.Responses?.[env.tableName] ?? []) as unknown as Attachment[];
  if (items.length !== unique.length) throw new HttpError(400, "ATTACHMENT_NOT_FOUND", "An attached file has expired or wasn't uploaded. Attach it again.");
  const ordered = unique.map((id) => items.find((i) => i.id === id)!);
  await Promise.all(
    ordered.map(async (a) => {
      const head = await s3.send(new HeadObjectCommand({ Bucket: env.bucketName, Key: a.key })).catch((e) => {
        console.warn("attachment check failed", { key: a.key, error: (e as Error).name });
        return null;
      });
      if (!head || head.ContentLength !== a.size) throw new HttpError(400, "ATTACHMENT_NOT_FOUND", `"${a.name}" didn't finish uploading. Attach it again.`);
    }),
  );
  return ordered;
}

export interface AttachmentInput {
  /** Image blocks for models that read images. */
  images: { name: string; format: ImageFormat; bytes: Uint8Array }[];
  /** What Codaq saw in each video (and in images, for models that can't read images). */
  notes: string[];
  usage: { inputTokens: number; outputTokens: number; rawMicro: number; chargeMicro: number; calls: number };
}

const WATCH_PROMPT = `You are watching a video a customer attached to a request for an app builder.
Describe it so a developer who can't see it can act on it:
1. What is shown, scene by scene, with timestamps (mm:ss). Name UI elements, screens, layouts, colours, text on screen (quote it exactly), and any errors.
2. Everything that is said (transcribe speech as accurately as you can; say if there is no speech).
3. If it shows an app or website: what the user does, what happens, and anything that looks broken.
Be factual and specific. No preamble.`;

/** Reads the files for the model: image bytes, and Nova 2 Lite's account of each video. */
export async function readAttachments(atts: Attachment[], rate: MarkupRate, opts: { modelReadsImages: boolean }): Promise<AttachmentInput> {
  const out: AttachmentInput = { images: [], notes: [], usage: { inputTokens: 0, outputTokens: 0, rawMicro: 0, chargeMicro: 0, calls: 0 } };
  for (const a of atts) {
    if (a.kind === "image" && opts.modelReadsImages) {
      const obj = await s3.send(new GetObjectCommand({ Bucket: env.bucketName, Key: a.key }));
      out.images.push({ name: a.name, format: IMAGE_TYPES[a.contentType]!, bytes: await obj.Body!.transformToByteArray() });
      continue;
    }
    const speech = a.kind === "video" ? videoSpeech(a).catch(() => null) : Promise.resolve(null);
    const content: ContentBlock[] =
      a.kind === "video"
        ? [{ video: { format: VIDEO_TYPES[a.contentType]!, source: { s3Location: { uri: `s3://${env.bucketName}/${a.key}` } } } }, { text: WATCH_PROMPT }]
        : [
            { image: { format: IMAGE_TYPES[a.contentType]!, source: { bytes: await (await s3.send(new GetObjectCommand({ Bucket: env.bucketName, Key: a.key }))).Body!.transformToByteArray() } } },
            { text: "Describe this image for a developer who can't see it: layout, every piece of visible text (quoted exactly), colours, UI elements, and anything that looks broken. No preamble." },
          ];
    bedrock ??= new BedrockRuntimeClient({ maxAttempts: 3, ...(process.env.BEDROCK_REGION ? { region: process.env.BEDROCK_REGION } : {}) });
    try {
      const r = await bedrock.send(new ConverseCommand({ modelId: VIDEO_MODEL, messages: [{ role: "user", content }], inferenceConfig: { maxTokens: 3000, temperature: 0.2 } }));
      const text = (r.output?.message?.content ?? []).map((c) => ("text" in c ? c.text : "")).join("").trim();
      const inTok = r.usage?.inputTokens ?? 0;
      const outTok = r.usage?.outputTokens ?? 0;
      const raw = Math.ceil(inTok * VIDEO_PRICE.inputPerM + outTok * VIDEO_PRICE.outputPerM);
      out.usage.inputTokens += inTok;
      out.usage.outputTokens += outTok;
      out.usage.rawMicro += raw;
      out.usage.chargeMicro += Math.ceil((raw * rate.numerator) / rate.denominator);
      out.usage.calls++;
      const heard = await speech;
      if (heard) {
        const raw2 = heard.seconds * TRANSCRIBE_MICRO_PER_SECOND;
        out.usage.rawMicro += raw2;
        out.usage.chargeMicro += Math.ceil((raw2 * rate.numerator) / rate.denominator);
      }
      const speechNote = a.kind === "video" ? `\n\nWhat is said in it (speech recognition): ${heard ? heard.text || "(no speech)" : "(not available for this video)"}` : "";
      out.notes.push(`${a.kind === "video" ? "Video" : "Image"} "${a.name}" (what Codaq saw in it):\n${text.slice(0, 12_000)}${speechNote.slice(0, 8000)}`);
    } catch (e) {
      console.warn("attachment understanding failed", { kind: a.kind, error: (e as Error).name, message: (e as Error).message?.slice(0, 200) });
      out.notes.push(`${a.kind === "video" ? "Video" : "Image"} "${a.name}": Codaq couldn't read this file. Tell the user and ask them to describe it or try another format.`);
    }
  }
  return out;
}

/**
 * Charges for reading attachments as soon as it is done. The cost is already spent then, so it must
 * not depend on the task starting (it can still be refused for credit, limits or concurrency).
 * Returns what was taken from the balance.
 */
export async function chargeForAttachments(input: { sub: string; generationId: string; projectId: string; usage: AttachmentInput["usage"] }): Promise<number> {
  const { rawMicro, chargeMicro } = input.usage;
  const r = await chargeUsage({
    sub: input.sub,
    kind: "ATTACHMENT",
    chargeMicro,
    rawMicro,
    idempotencyKey: `att:${input.generationId}`,
    details: { generationId: input.generationId, projectId: input.projectId, note: "Reading attached files" },
  });
  return r.charged;
}

/** Text added to the user's message that says what is attached. */
export function attachmentPreamble(atts: Attachment[], input: AttachmentInput): string {
  if (!atts.length) return "";
  const list = atts.map((a) => `- ${a.kind}: "${a.name}"`).join("\n");
  return [
    `The user attached ${atts.length} file${atts.length > 1 ? "s" : ""} to this message:\n${list}`,
    input.images.length ? "The images are included with this message; look at them carefully." : "",
    ...input.notes,
    "Use what you see in them for this request. If the user wants an attached image inside the app, say you'll use it and ask them to add it to the project (Upload) when it isn't already there.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Image content blocks for the user message (models that read images). */
export function imageBlocks(input: AttachmentInput): ContentBlock[] {
  return input.images.map((i) => ({ image: { format: i.format, source: { bytes: i.bytes } } }) as ContentBlock);
}

/** Models that read images natively on Bedrock. Others get Nova 2 Lite's description instead. */
export function modelReadsImages(m: { provider: string; id: string; bedrockModelId: string }): boolean {
  return m.provider === "Anthropic" || m.id === "nova-pro" || /nova-(pro|lite|2-lite)/.test(m.bedrockModelId);
}
