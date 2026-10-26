import { createHash } from "node:crypto";
import { BedrockRuntimeClient, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { MarkupRate } from "@codaq/core";

/**
 * Text-to-image for user apps (capability "imageGeneration"), via Stability on Bedrock.
 * Nova Canvas v1 is end-of-life, and Stability models run in us-west-2 only.
 * Image models garble lettering, so this is for photos/illustrations — never logos or text.
 */
export const IMAGE_MODEL = "stability.stable-image-core-v1:1";
/**
 * Raw cost per image, billed at the platform markup. Public list price is $0.03–0.04 per image;
 * the higher figure is used so we never bill below cost.
 */
export const IMAGE_RAW_MICRO = 40_000;
/** Per task: enough for a hero plus a few product/section shots without runaway spend. */
export const MAX_IMAGES_PER_TASK = 6;

export const ASPECT_RATIOS = ["16:9", "21:9", "3:2", "5:4", "1:1", "4:5", "2:3", "9:16"] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export interface GeneratedImage {
  url: string;
  aspectRatio: AspectRatio;
  rawMicro: number;
  chargeMicro: number;
}

export class ImageGenerationError extends Error {
  constructor(
    message: string,
    readonly code: "FILTERED" | "FAILED",
  ) {
    super(message);
  }
}

let bedrockWest: BedrockRuntimeClient | null = null;
let s3: S3Client | null = null;

export function imageChargeMicro(rate: MarkupRate): { rawMicro: number; chargeMicro: number } {
  return { rawMicro: IMAGE_RAW_MICRO, chargeMicro: Math.ceil((IMAGE_RAW_MICRO * rate.numerator) / rate.denominator) };
}

/** True when this function is configured to generate images. */
export function imageGenerationConfigured(): boolean {
  return Boolean(process.env.ASSETS_BUCKET && process.env.ASSETS_BASE_URL);
}

/** Stores image bytes under a content-addressed key and returns the permanent CDN URL. */
export async function storeAsset(projectId: string, bytes: Buffer, ext: "jpg" | "png" | "svg" | "webp" | "gif" | "mp4", contentType: string): Promise<string> {
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 24);
  const key = `p/${projectId.replace(/[^a-zA-Z0-9-]/g, "").slice(0, 64)}/${hash}.${ext}`;
  s3 ??= new S3Client({});
  await s3.send(
    new PutObjectCommand({ Bucket: process.env.ASSETS_BUCKET!, Key: key, Body: bytes, ContentType: contentType, CacheControl: "public, max-age=31536000, immutable" }),
  );
  return `${process.env.ASSETS_BASE_URL!.replace(/\/$/, "")}/${key}`;
}

/** Generates one image and stores it. Throws ImageGenerationError (FILTERED when Stability refuses). */
export async function generateImage(req: { prompt: string; negativePrompt?: string; aspectRatio: AspectRatio; projectId: string; rate: MarkupRate }): Promise<GeneratedImage> {
  bedrockWest ??= new BedrockRuntimeClient({ region: process.env.IMAGE_REGION ?? "us-west-2", maxAttempts: 2 });
  const body = {
    prompt: req.prompt.slice(0, 2000),
    negative_prompt: [req.negativePrompt, "text, letters, words, watermark, logo, signature, distorted hands"].filter(Boolean).join(", ").slice(0, 2000),
    aspect_ratio: req.aspectRatio,
    output_format: "jpeg", // Bedrock accepts png|jpeg (not webp); jpeg keeps photos small
  };
  let out: { images?: string[]; finish_reasons?: (string | null)[] };
  try {
    const res = await bedrockWest.send(new InvokeModelCommand({ modelId: IMAGE_MODEL, contentType: "application/json", accept: "application/json", body: JSON.stringify(body) }));
    out = JSON.parse(Buffer.from(res.body).toString());
  } catch (e) {
    const msg = (e as Error).message ?? "";
    if (/filter|content|moderat/i.test(msg)) throw new ImageGenerationError("Codaq's image engine declined this prompt.", "FILTERED");
    console.warn("image generation failed", msg.slice(0, 300));
    throw new ImageGenerationError("Codaq's image engine couldn't make this image. Please try again.", "FAILED");
  }
  const reason = out.finish_reasons?.[0];
  const b64 = out.images?.[0];
  if (reason) throw new ImageGenerationError(`The image model declined this prompt (${reason}).`, "FILTERED");
  if (!b64) throw new ImageGenerationError("The image model returned no image.", "FAILED");
  const url = await storeAsset(req.projectId, Buffer.from(b64, "base64"), "jpg", "image/jpeg");
  return { url, aspectRatio: req.aspectRatio, ...imageChargeMicro(req.rate) };
}
