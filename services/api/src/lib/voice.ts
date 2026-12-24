/**
 * Voice prompts (speech to text), free to customers. The app records a short clip (any format the
 * device makes: webm/ogg in browsers, mp4/m4a on iOS and Android) and sends it to the API, which
 * stores it privately and has Amazon Transcribe turn it into text. The clip and the
 * transcript are deleted as soon as the text is returned (and by a 1-day lifecycle rule anyway).
 *
 * Cost (Codaq pays): Amazon Transcribe batch, $0.006 per minute in us-east-1, billed per second
 * with a 15-second minimum. Bounded by per-account limits and a platform daily cap.
 */
import { GetTranscriptionJobCommand, StartTranscriptionJobCommand, TranscribeClient, type LanguageCode } from "@aws-sdk/client-transcribe";
import { DeleteObjectsCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { addStats } from "./ledger.js";
import { ddb, newId, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";
import { DAY, hit, HOUR } from "./rate.js";

const s3 = new S3Client({});
const transcribe = new TranscribeClient({});

export const VOICE_LIMITS = {
  /** Longest clip (the recorder stops itself here). */
  maxSeconds: 60,
  maxBytes: 4 * 1024 * 1024,
  clipsPerHour: 40,
  clipsPerDay: 150,
  /** Every account together, per UTC day (≈ $3 of Transcribe at most). */
  platformClipsPerDay: 2000,
} as const;

const FORMATS: Record<string, { ext: string; media: "webm" | "ogg" | "mp4" | "m4a" | "wav" | "mp3" | "flac" | "amr" }> = {
  "audio/webm": { ext: "webm", media: "webm" },
  "audio/ogg": { ext: "ogg", media: "ogg" },
  "audio/mp4": { ext: "mp4", media: "mp4" },
  "audio/m4a": { ext: "m4a", media: "m4a" },
  "audio/x-m4a": { ext: "m4a", media: "m4a" },
  "audio/aac": { ext: "m4a", media: "m4a" },
  "audio/wav": { ext: "wav", media: "wav" },
  "audio/x-wav": { ext: "wav", media: "wav" },
  "audio/mpeg": { ext: "mp3", media: "mp3" },
  "audio/flac": { ext: "flac", media: "flac" },
  "audio/amr": { ext: "amr", media: "amr" },
};
const LANGUAGES: LanguageCode[] = ["en-US", "en-GB", "en-AU", "en-IN", "en-ZA", "fr-FR", "pt-BR", "es-ES", "ar-SA", "sw-KE"] as LanguageCode[];

const clipKey = (sub: string, id: string, ext: string) => `voice/${sub}/${id}.${ext}`;
const outKey = (sub: string, id: string) => `voice-out/${sub}/${id}.json`;
const jobName = (id: string) => `codaq-${env.stage}-voice-${id}`;
const recordKey = (sub: string, id: string) => ({ PK: `USER#${sub}`, SK: `VOICE#${id}` });

/** Step 1: one recorded clip (base64) → stored privately, transcription started. */
export async function startVoice(sub: string, body: { audio: string; contentType: string; language?: string }) {
  const base = body.contentType.split(";")[0]!.trim().toLowerCase();
  const fmt = FORMATS[base];
  if (!fmt) throw new HttpError(400, "UNSUPPORTED_AUDIO", "This recording format isn't supported.");
  const bytes = Buffer.from(body.audio, "base64");
  if (bytes.length < 200) throw new HttpError(400, "VOICE_EMPTY", "That recording was empty. Hold the mic button a little longer.");
  if (bytes.length > VOICE_LIMITS.maxBytes) throw new HttpError(413, "VOICE_TOO_LONG", `Recordings can be up to ${VOICE_LIMITS.maxSeconds} seconds.`);
  const language = (LANGUAGES as string[]).includes(body.language ?? "") ? (body.language as LanguageCode) : ("en-US" as LanguageCode);
  if ((await hit("VOICE_H", sub, HOUR)) > VOICE_LIMITS.clipsPerHour) throw new HttpError(429, "VOICE_LIMIT", "You've used voice a lot this hour. Type your message, or try again in a little while.");
  if ((await hit("VOICE_D", sub, DAY)) > VOICE_LIMITS.clipsPerDay) throw new HttpError(429, "VOICE_LIMIT", "You've reached today's voice limit. Type your message, or try again tomorrow.");
  if ((await hit("VOICE_ALL", "all", DAY)) > VOICE_LIMITS.platformClipsPerDay) throw new HttpError(503, "VOICE_BUSY", "Voice is very busy right now. Please type your message.");
  const id = newId();
  const key = clipKey(sub, id, fmt.ext);
  await s3.send(new PutObjectCommand({ Bucket: env.bucketName, Key: key, Body: bytes, ContentType: base }));
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...recordKey(sub, id), key, media: fmt.media, language, createdAt: nowIso(), ttl: ttlIn(DAY / 1000) } }));
  const r = await transcribeVoice(sub, id, 18_000);
  return { id, ...r };
}

/**
 * Step 2: transcribe the uploaded clip. Waits up to ~20 s (a short clip is usually ready); if it
 * isn't, answers { pending: true } and the app asks again.
 */
export async function transcribeVoice(sub: string, id: string, waitMs = 20_000): Promise<{ pending: boolean; text?: string }> {
  if (!/^[0-9a-f]{20}$/.test(id)) throw new HttpError(400, "INVALID_ID");
  const rec = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: recordKey(sub, id), ConsistentRead: true }))).Item;
  if (!rec) throw new HttpError(404, "NOT_FOUND", "That recording wasn't found. Please record again.");
  if (rec.text !== undefined) return { pending: false, text: String(rec.text) };
  if (!rec.started) {
    try {
      await transcribe.send(
        new StartTranscriptionJobCommand({
          TranscriptionJobName: jobName(id),
          Media: { MediaFileUri: `s3://${env.bucketName}/${rec.key}` },
          MediaFormat: rec.media,
          LanguageCode: rec.language,
          OutputBucketName: env.bucketName,
          OutputKey: outKey(sub, id),
        }),
      );
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (name === "ConflictException") {
        /* already started by a retry */
      } else if (name === "BadRequestException") {
        throw new HttpError(400, "VOICE_UNREADABLE", "That recording couldn't be read. Please try again, a little closer to the microphone.");
      } else throw e;
    }
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...rec, started: nowIso() } }));
    await addStats({ voice_clips: 1 }).catch(() => undefined);
  }
  const until = Date.now() + waitMs;
  for (;;) {
    const job = (await transcribe.send(new GetTranscriptionJobCommand({ TranscriptionJobName: jobName(id) }))).TranscriptionJob;
    if (job?.TranscriptionJobStatus === "COMPLETED") {
      const out = await s3.send(new GetObjectCommand({ Bucket: env.bucketName, Key: outKey(sub, id) }));
      const json = JSON.parse(await out.Body!.transformToString()) as { results?: { transcripts?: { transcript: string }[] } };
      const text = (json.results?.transcripts ?? []).map((t) => t.transcript).join(" ").trim().slice(0, 8000);
      await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...rec, started: rec.started ?? nowIso(), text, doneAt: nowIso() } }));
      // Nothing kept: the audio and the transcript file go now (a lifecycle rule backs this up).
      await s3.send(new DeleteObjectsCommand({ Bucket: env.bucketName, Delete: { Objects: [{ Key: String(rec.key) }, { Key: outKey(sub, id) }] } })).catch(() => undefined);
      return { pending: false, text };
    }
    if (job?.TranscriptionJobStatus === "FAILED") {
      await s3.send(new DeleteObjectsCommand({ Bucket: env.bucketName, Delete: { Objects: [{ Key: String(rec.key) }] } })).catch(() => undefined);
      throw new HttpError(400, "VOICE_UNREADABLE", "That recording couldn't be turned into text. Please try again.");
    }
    if (Date.now() > until) return { pending: true };
    await new Promise((r) => setTimeout(r, 1200));
  }
}
