/**
 * Realistic AI video clips (agent tool generate_video_clip) with Luma Ray2 on Amazon Bedrock:
 * text-to-video, or image-to-video from a starting picture, 5 or 9 seconds, 540p or 720p, no sound.
 * Ray2 runs in us-west-2 and writes its MP4 to a bucket in that Region; the clip is then copied to
 * the permanent assets CDN and the original deleted.
 *
 * Price (AWS Price List, us-west-2, AWS Marketplace usage "Luma Ray2"): $0.75 per second of video at
 * 540p, $1.50 per second at 720p. The customer pays that × the plan's markup, like generated images.
 * Narration, music and captions come from create_video, which can play these clips inside a scene.
 */
import { BedrockRuntimeClient, GetAsyncInvokeCommand, StartAsyncInvokeCommand } from "@aws-sdk/client-bedrock-runtime";
import { DeleteObjectCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { MarkupRate } from "@codaq/core";
import { storeAsset } from "./image-gen.js";

export const CLIP_MODEL = "luma.ray-v2:0";
export const CLIP_REGION = "us-west-2";
/** micro-USD per second of generated video. */
export const CLIP_RAW_MICRO_PER_SECOND = { "540p": 750_000, "720p": 1_500_000 } as const;
export type ClipResolution = keyof typeof CLIP_RAW_MICRO_PER_SECOND;
export type ClipDuration = "5s" | "9s";
export const CLIP_ASPECTS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "9:21"] as const;

export class ClipError extends Error {
  constructor(
    message: string,
    readonly code: "FILTERED" | "FAILED" | "TIMEOUT",
  ) {
    super(message);
  }
}

let bedrock: BedrockRuntimeClient | null = null;
let s3West: S3Client | null = null;

export function clipConfigured(): boolean {
  return Boolean(process.env.CLIP_BUCKET && process.env.ASSETS_BUCKET && process.env.ASSETS_BASE_URL);
}

/** Real cost and the customer's price (× the Console's clip markup). */
export function clipCharge(duration: ClipDuration, resolution: ClipResolution, markupX: number): { rawMicro: number; chargeMicro: number } {
  const rawMicro = (duration === "9s" ? 9 : 5) * CLIP_RAW_MICRO_PER_SECOND[resolution];
  return { rawMicro, chargeMicro: Math.ceil(rawMicro * markupX) };
}

/** The customer must ask for HD or a longer clip; otherwise the cheapest standard clip is made. */
export function clipSpec(prompt: string, requested: { duration: ClipDuration; resolution: ClipResolution }, allowHd: boolean): { duration: ClipDuration; resolution: ClipResolution } {
  const wantsHd = /\b(720p?|hd|high[- ]?(quality|res(olution)?)|1080p?|sharper)\b/i.test(prompt);
  const wantsLong = /\b(9|nine|10|ten|longer)[- ]?(s|sec|secs|seconds?)\b|\blonger (clip|video|shot)\b/i.test(prompt);
  return {
    resolution: requested.resolution === "720p" && wantsHd && allowHd ? "720p" : "540p",
    duration: requested.duration === "9s" && wantsLong ? "9s" : "5s",
  };
}

export interface ClipRequest {
  prompt: string;
  duration: ClipDuration;
  resolution: ClipResolution;
  aspectRatio: (typeof CLIP_ASPECTS)[number];
  loop?: boolean;
  /** JPEG/PNG to start from (image-to-video), e.g. the user's product photo. */
  startImage?: { bytes: Uint8Array; mediaType: "image/jpeg" | "image/png" };
  projectId: string;
  /** Hard stop for waiting on the model. */
  deadline: number;
}

/** Generates one clip and returns its permanent CDN URL. Throws ClipError with a user-safe message. */
export async function generateClip(req: ClipRequest): Promise<{ url: string; seconds: number }> {
  bedrock ??= new BedrockRuntimeClient({ region: CLIP_REGION, maxAttempts: 2 });
  s3West ??= new S3Client({ region: CLIP_REGION });
  const bucket = process.env.CLIP_BUCKET!;
  const prefix = `clips/${req.projectId.replace(/[^a-zA-Z0-9-]/g, "").slice(0, 64)}/${Date.now().toString(36)}`;
  const modelInput: Record<string, unknown> = {
    prompt: req.prompt.slice(0, 1500),
    duration: req.duration,
    resolution: req.resolution,
    aspect_ratio: req.aspectRatio,
    loop: Boolean(req.loop),
    ...(req.startImage
      ? { keyframes: { frame0: { type: "image", source: { type: "base64", media_type: req.startImage.mediaType, data: Buffer.from(req.startImage.bytes).toString("base64") } } } }
      : {}),
  };
  let arn: string;
  try {
    const r = await bedrock.send(new StartAsyncInvokeCommand({ modelId: CLIP_MODEL, modelInput: modelInput as never, outputDataConfig: { s3OutputDataConfig: { s3Uri: `s3://${bucket}/${prefix}/` } } }));
    arn = r.invocationArn!;
  } catch (e) {
    const msg = (e as Error).message ?? "";
    if (/filter|moderat|content policy|blocked/i.test(msg)) throw new ClipError("Codaq's video engine declined this prompt. Describe the scene differently.", "FILTERED");
    console.warn("clip start failed", msg.slice(0, 300));
    throw new ClipError("Codaq's video engine couldn't start this clip. Please try again in a moment.", "FAILED");
  }
  for (;;) {
    const job = await bedrock.send(new GetAsyncInvokeCommand({ invocationArn: arn }));
    if (job.status === "Completed") break;
    if (job.status === "Failed") {
      const why = job.failureMessage ?? "";
      console.warn("clip failed", why.slice(0, 300));
      throw new ClipError(/filter|moderat|policy|safety/i.test(why) ? "Codaq's video engine declined this prompt. Describe the scene differently." : "Codaq's video engine couldn't finish this clip. Please try again.", /filter|moderat|policy|safety/i.test(why) ? "FILTERED" : "FAILED");
    }
    if (Date.now() > req.deadline) throw new ClipError("The video is taking longer than this task allows. Ask again in a new message.", "TIMEOUT");
    await new Promise((r) => setTimeout(r, 6000));
  }
  const id = arn.split("/").pop()!;
  const key = `${prefix}/${id}/output.mp4`;
  const obj = await s3West.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const bytes = Buffer.from(await obj.Body!.transformToByteArray());
  const url = await storeAsset(req.projectId, bytes, "mp4", "video/mp4");
  await Promise.all(
    [key, `${prefix}/${id}/manifest.json`].map((k) => s3West!.send(new DeleteObjectCommand({ Bucket: bucket, Key: k })).catch(() => undefined)),
  );
  return { url, seconds: req.duration === "9s" ? 9 : 5 };
}
