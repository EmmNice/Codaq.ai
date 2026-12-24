import { createHash } from "node:crypto";
import { BedrockRuntimeClient, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { IMAGE_PRICE_LABELS, IMAGE_RAW_PRICES, type MarkupRate } from "@codaq/core";

/**
 * Images for user apps and designs (capability "imageGeneration"), via Stability on Bedrock in
 * us-west-2 (Nova Canvas reached end of life on 30 Sep 2026).
 *   generate: standard (Stable Image Core), pro (SD 3.5 Large), premium (Stable Image Ultra)
 *   edit:     remove the background, swap an object, sharpen/enlarge (Stability Image Services)
 * Everything is billed at AWS's price × the task's markup (3×, 4× on Pay as you go).
 * Image models garble lettering, so text and logos are never drawn by them: designs put real text
 * on top in code (create_graphic), and logos come from create_logo.
 */
export const IMAGE_MODEL = "stability.stable-image-core-v1:1";

export type ImageQuality = "standard" | "pro" | "premium";
/** AWS list price per image (Bedrock, Oct 2026), in micro-USD. */
export const IMAGE_QUALITIES: Record<ImageQuality, { model: string; rawMicro: number; label: string }> = {
  standard: { model: IMAGE_MODEL, rawMicro: IMAGE_RAW_PRICES.standard, label: IMAGE_PRICE_LABELS.standard },
  pro: { model: "stability.sd3-5-large-v1:0", rawMicro: IMAGE_RAW_PRICES.pro, label: IMAGE_PRICE_LABELS.pro },
  premium: { model: "stability.stable-image-ultra-v1:1", rawMicro: IMAGE_RAW_PRICES.premium, label: IMAGE_PRICE_LABELS.premium },
};

export type ImageEdit = "remove_background" | "replace" | "upscale";
/** Image Services are reached through the US cross-region inference profile. */
export const IMAGE_EDITS: Record<ImageEdit, { model: string; rawMicro: number; label: string }> = {
  remove_background: { model: "us.stability.stable-image-remove-background-v1:0", rawMicro: IMAGE_RAW_PRICES.remove_background, label: IMAGE_PRICE_LABELS.remove_background },
  replace: { model: "us.stability.stable-image-search-replace-v1:0", rawMicro: IMAGE_RAW_PRICES.replace, label: IMAGE_PRICE_LABELS.replace },
  upscale: { model: "us.stability.stable-fast-upscale-v1:0", rawMicro: IMAGE_RAW_PRICES.upscale, label: IMAGE_PRICE_LABELS.upscale },
};
/** Every Bedrock model id this file calls (infra grants exactly these). */
export const IMAGE_MODEL_IDS = [...new Set([...Object.values(IMAGE_QUALITIES), ...Object.values(IMAGE_EDITS)].map((m) => m.model))];
/**
 * Raw cost per image, billed at the platform markup. Public list price is $0.03–0.04 per image;
 * the higher figure is used so we never bill below cost.
 */
export const IMAGE_RAW_MICRO: number = IMAGE_RAW_PRICES.standard;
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

export function imageChargeMicro(rate: MarkupRate, rawMicro = IMAGE_RAW_MICRO): { rawMicro: number; chargeMicro: number } {
  return { rawMicro, chargeMicro: Math.ceil((rawMicro * rate.numerator) / rate.denominator) };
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
/** One Stability call on Bedrock: returns the first image's bytes, or a user-safe ImageGenerationError. */
async function invokeStability(modelId: string, body: Record<string, unknown>, what: string): Promise<Buffer> {
  bedrockWest ??= new BedrockRuntimeClient({ region: process.env.IMAGE_REGION ?? "us-west-2", maxAttempts: 2 });
  let out: { images?: string[]; finish_reasons?: (string | null)[] };
  try {
    const res = await bedrockWest.send(new InvokeModelCommand({ modelId, contentType: "application/json", accept: "application/json", body: JSON.stringify(body) }));
    out = JSON.parse(Buffer.from(res.body).toString());
  } catch (e) {
    const msg = (e as Error).message ?? "";
    if (/filter|moderat/i.test(msg)) throw new ImageGenerationError(`Codaq's image engine declined this ${what}.`, "FILTERED");
    if (/pixel|dimension|size|aspect/i.test(msg)) throw new ImageGenerationError(`This image is the wrong size for that (${msg.slice(0, 160)}).`, "FAILED");
    console.warn("image call failed", modelId, msg.slice(0, 300));
    throw new ImageGenerationError(`Codaq's image engine couldn't do this ${what}. Please try again.`, "FAILED");
  }
  const reason = out.finish_reasons?.[0];
  const b64 = out.images?.[0];
  if (reason) throw new ImageGenerationError(`The image model declined this ${what} (${reason}).`, "FILTERED");
  if (!b64) throw new ImageGenerationError("The image model returned no image.", "FAILED");
  return Buffer.from(b64, "base64");
}

export async function generateImage(req: { prompt: string; negativePrompt?: string; aspectRatio: AspectRatio; projectId: string; rate: MarkupRate; quality?: ImageQuality }): Promise<GeneratedImage> {
  const q = IMAGE_QUALITIES[req.quality ?? "standard"];
  const body = {
    prompt: req.prompt.slice(0, 2000),
    negative_prompt: [req.negativePrompt, "text, letters, words, watermark, logo, signature, distorted hands"].filter(Boolean).join(", ").slice(0, 2000),
    aspect_ratio: req.aspectRatio,
    output_format: "jpeg", // Bedrock accepts png|jpeg (not webp); jpeg keeps photos small
    ...(q.model.includes("sd3") ? { mode: "text-to-image" } : {}),
  };
  const bytes = await invokeStability(q.model, body, "prompt");
  const url = await storeAsset(req.projectId, bytes, "jpg", "image/jpeg");
  return { url, aspectRatio: req.aspectRatio, ...imageChargeMicro(req.rate, q.rawMicro) };
}

/** True when `url` is one of Codaq's own stored assets (the only images edit_image will read). */
export function isOwnAsset(url: string): boolean {
  const base = process.env.ASSETS_BASE_URL?.replace(/\/$/, "");
  return Boolean(base && url.startsWith(`${base}/p/`) && !url.includes(".."));
}

const MAX_EDIT_BYTES = 10 * 1024 * 1024;

/** Reads one of Codaq's stored images (generated, designed or an attachment the agent published). */
export async function readOwnAsset(url: string): Promise<Buffer> {
  if (!isOwnAsset(url)) throw new ImageGenerationError("Only images Codaq made or published for this project can be edited. Publish an attachment with use_attachment first.", "FAILED");
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new ImageGenerationError("That image couldn't be read.", "FAILED");
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > MAX_EDIT_BYTES) throw new ImageGenerationError("That image is too large to edit (10 MB at most).", "FAILED");
  return bytes;
}

/** Edits a stored image and stores the result (PNG, so a removed background stays transparent). */
export async function editImage(req: { action: ImageEdit; image: Buffer; search?: string; prompt?: string; projectId: string; rate: MarkupRate }): Promise<{ url: string; rawMicro: number; chargeMicro: number }> {
  const e = IMAGE_EDITS[req.action];
  const image = req.image.toString("base64");
  const body =
    req.action === "replace"
      ? { image, search_prompt: (req.search ?? "").slice(0, 500), prompt: (req.prompt ?? "").slice(0, 2000), output_format: "png" }
      : req.action === "upscale"
        ? { image, output_format: "png" }
        : { image, output_format: "png" };
  const bytes = await invokeStability(e.model, body, "edit");
  const url = await storeAsset(req.projectId, bytes, "png", "image/png");
  return { url, ...imageChargeMicro(req.rate, e.rawMicro) };
}
