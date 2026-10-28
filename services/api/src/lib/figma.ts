/**
 * Figma REST API adapter (https://www.figma.com/developers/api).
 *
 * Only api.figma.com is ever contacted: the host is fixed here and the file key / node id come
 * from parseFigmaUrl (validated characters), so user input can't redirect the request. The
 * user's personal access token is stored encrypted like other integrations (http/deploy.ts,
 * provider "figma"), decrypted only for the call, and never logged or given to a model.
 */
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import type { FigmaNode, FigmaUrl } from "@codaq/core/figma";
import { decryptSecret } from "./crypto.js";
import { ddb } from "./db.js";
import { env } from "./env.js";

const API = "https://api.figma.com/v1";
export const FIGMA_TIMEOUT_MS = 15_000;
/** Largest response read from Figma (a frame with vector geometry can be several MB). */
export const FIGMA_MAX_BYTES = 10 * 1024 * 1024;

export type FigmaErrorCode = "FIGMA_TOKEN_REJECTED" | "FIGMA_NOT_FOUND" | "FIGMA_RATE_LIMITED" | "FIGMA_TOO_LARGE" | "FIGMA_NO_FRAME" | "FIGMA_UNAVAILABLE";

export class FigmaError extends Error {
  constructor(
    readonly code: FigmaErrorCode,
    readonly status: number,
    message: string,
    /** Rate limited: seconds until Figma accepts requests again (from Retry-After). */
    readonly retryAfterSec?: number,
  ) {
    super(message);
  }
}

/** "in about 3 minutes" / "in about 4 days", for Retry-After seconds. */
export function waitText(sec: number): string {
  if (sec < 90) return "in about a minute";
  if (sec < 90 * 60) return `in about ${Math.round(sec / 60)} minutes`;
  if (sec < 36 * 3600) return `in about ${Math.round(sec / 3600)} hours`;
  return `in about ${Math.round(sec / 86400)} days`;
}

export interface FigmaDeps {
  fetch: typeof fetch;
}
const defaultDeps: FigmaDeps = { fetch: (...a) => fetch(...a) };

async function readCapped(res: Response, max: number): Promise<string>;
async function readCapped(res: Response, max: number, binary: true): Promise<Uint8Array>;
async function readCapped(res: Response, max: number, binary = false): Promise<string | Uint8Array> {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > max) throw new FigmaError("FIGMA_TOO_LARGE", 413, "This Figma frame is too large to import. Select a smaller frame and copy its link.");
  if (!res.body) return binary ? new Uint8Array() : "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw new FigmaError("FIGMA_TOO_LARGE", 413, "This Figma frame is too large to import. Select a smaller frame and copy its link.");
    }
    chunks.push(value);
  }
  const all = Buffer.concat(chunks);
  return binary ? all : all.toString("utf8");
}

/** GET a Figma API path with the user's token; maps failures to user-facing errors. */
export async function figmaGet<T>(token: string, path: string, deps: FigmaDeps = defaultDeps): Promise<T> {
  if (!/^\/[\w/:?=&%,.-]+$/.test(path)) throw new FigmaError("FIGMA_NOT_FOUND", 400, "Invalid Figma request.");
  let res: Response;
  try {
    res = await deps.fetch(`${API}${path}`, { headers: { "X-Figma-Token": token, accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(FIGMA_TIMEOUT_MS) });
  } catch {
    throw new FigmaError("FIGMA_UNAVAILABLE", 502, "Figma didn't answer in time. Try again in a moment.");
  }
  if (res.status === 401 || res.status === 403) throw new FigmaError("FIGMA_TOKEN_REJECTED", 400, "Figma rejected the access token, or it can't open this file. Check the token on the Integrations page and that you can view the file.");
  if (res.status === 404) throw new FigmaError("FIGMA_NOT_FOUND", 404, "Figma couldn't find that file or frame. Copy the link again from Figma (Share → Copy link).");
  if (res.status === 429) {
    // Figma's limits depend on the file's plan: files on the free Starter plan allow only a few
    // API reads per month, and Retry-After can be days. Say so plainly and offer the way around it.
    const after = Number(res.headers.get("retry-after"));
    const sec = Number.isFinite(after) && after > 0 ? after : undefined;
    const long = sec !== undefined && sec > 3600;
    throw new FigmaError(
      "FIGMA_RATE_LIMITED",
      429,
      `Figma isn't allowing more API reads of this file ${sec ? `until ${waitText(sec).replace(/^in /, "")} from now` : "right now"}.${long || sec === undefined ? " Files on Figma's free Starter plan allow only a few reads per month." : ""} Import a screenshot of the frame instead, or try again later.`,
      sec,
    );
  }
  if (!res.ok) throw new FigmaError("FIGMA_UNAVAILABLE", 502, `Figma returned an error (${res.status}). Try again later.`);
  const body = await readCapped(res, FIGMA_MAX_BYTES);
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new FigmaError("FIGMA_UNAVAILABLE", 502, "Figma returned an unreadable response.");
  }
}

/** Checks a personal access token and returns the account it belongs to. */
export async function verifyFigmaToken(token: string, deps?: FigmaDeps): Promise<{ account: string }> {
  const me = await figmaGet<{ email?: string; handle?: string }>(token, "/me", deps);
  return { account: me.handle || me.email || "Figma account" };
}

/** The user's stored Figma token, or undefined when Figma isn't connected. */
export async function figmaToken(sub: string): Promise<string | undefined> {
  const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `USER#${sub}`, SK: "INTEGRATION#figma" } }))).Item;
  return item?.token ? decryptSecret(String(item.token), { sub, provider: "figma" }) : undefined;
}

const FRAME_TYPES = new Set(["FRAME", "COMPONENT", "COMPONENT_SET", "INSTANCE", "SECTION", "GROUP"]);

/**
 * The frame to import: the node in the link, or (a link to the whole file) the first frame on
 * the first page. Vector geometry is included so icons become real SVG paths.
 */
export async function fetchFigmaFrame(token: string, ref: FigmaUrl, deps?: FigmaDeps): Promise<{ fileName: string; node: FigmaNode }> {
  const nodeId = ref.nodeId;
  if (!nodeId) {
    // One read for the whole file (Starter-plan files allow very few): the first frame of the first page.
    const file = await figmaGet<{ name?: string; document?: { children?: { type: string; children?: FigmaNode[] }[] } }>(token, `/files/${ref.fileKey}?geometry=paths`, deps);
    const page = file.document?.children?.find((c) => c.type === "CANVAS");
    const frame = page?.children?.find((c) => FRAME_TYPES.has(c.type) && c.visible !== false);
    if (!frame) throw new FigmaError("FIGMA_NO_FRAME", 400, "That file's first page has no frames. In Figma, select the frame to import and copy its link.");
    return { fileName: file.name ?? "", node: frame };
  }
  const fileName = "";
  const res = await figmaGet<{ name?: string; nodes?: Record<string, { document?: FigmaNode } | null> }>(token, `/files/${ref.fileKey}/nodes?ids=${encodeURIComponent(nodeId)}&geometry=paths`, deps);
  const node = res.nodes?.[nodeId]?.document;
  if (!node) throw new FigmaError("FIGMA_NOT_FOUND", 404, "Figma couldn't find that frame. Copy the link again from Figma (right-click the frame → Copy link to selection).");
  if (node.type === "CANVAS" || node.type === "DOCUMENT") throw new FigmaError("FIGMA_NO_FRAME", 400, "That link points to a whole page. Select a single frame in Figma and copy its link.");
  return { fileName: res.name ?? fileName, node };
}

// ── Cache: re-importing the same frame doesn't spend another Figma read ───────────────────────

export const FIGMA_CACHE_HOURS = 24;
let s3: S3Client | null = null;
const cacheKey = (sub: string, ref: FigmaUrl) => `figma-cache/${sub.replace(/[^\w-]/g, "")}/${ref.fileKey}/${(ref.nodeId ?? "first").replace(":", "-")}.json`;

/** The frame from Codaq's cache (fetched by this user within FIGMA_CACHE_HOURS), or null. */
export async function cachedFrame(sub: string, ref: FigmaUrl): Promise<{ fileName: string; node: FigmaNode; fetchedAt: string } | null> {
  if (!process.env.BUCKET_NAME) return null;
  s3 ??= new S3Client({});
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket: process.env.BUCKET_NAME, Key: cacheKey(sub, ref) }));
    const v = JSON.parse(await r.Body!.transformToString()) as { fileName: string; node: FigmaNode; fetchedAt: string };
    return Date.now() - Date.parse(v.fetchedAt) < FIGMA_CACHE_HOURS * 3600_000 ? v : null;
  } catch {
    return null;
  }
}

export async function cacheFrame(sub: string, ref: FigmaUrl, frame: { fileName: string; node: FigmaNode }): Promise<void> {
  if (!process.env.BUCKET_NAME) return;
  s3 ??= new S3Client({});
  await s3
    .send(new PutObjectCommand({ Bucket: process.env.BUCKET_NAME, Key: cacheKey(sub, ref), Body: JSON.stringify({ ...frame, fetchedAt: new Date().toISOString() }), ContentType: "application/json", ServerSideEncryption: "AES256" }))
    .catch((e) => console.warn("figma cache write failed", (e as Error).name));
}

// ── Images: copied from Figma into Codaq's asset storage (Figma's URLs expire) ────────────────

export const FIGMA_IMAGE_LIMITS = { maxImages: 20, maxBytes: 8 * 1024 * 1024, totalBytes: 40 * 1024 * 1024 } as const;
/** Figma serves image fills from its own S3 buckets; nothing else is downloaded. */
const IMAGE_HOST = /(^|\.)(amazonaws\.com|figma\.com)$/;

/** File type from the first bytes (never trusted from headers or names). */
export function sniffImage(b: Uint8Array): { ext: "png" | "jpg" | "gif" | "webp"; type: string } | null {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { ext: "png", type: "image/png" };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", type: "image/jpeg" };
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { ext: "gif", type: "image/gif" };
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return { ext: "webp", type: "image/webp" };
  return null;
}

export interface ImageCopyDeps extends FigmaDeps {
  store: (bytes: Buffer, ext: "png" | "jpg" | "gif" | "webp", type: string) => Promise<string>;
}

/**
 * One Figma read (GET /files/:key/images) for the URLs of the frame's image fills, then each image
 * is downloaded and stored on Codaq's asset CDN. Never fails the import: images that can't be
 * copied stay placeholders, and the reason is returned.
 */
export async function copyFigmaImages(token: string, fileKey: string, refs: string[], deps: ImageCopyDeps): Promise<{ images: Record<string, string>; skipped: number; tooLarge: string[]; note?: string }> {
  if (!refs.length) return { images: {}, skipped: 0, tooLarge: [] };
  let urls: Record<string, string | null>;
  try {
    urls = (await figmaGet<{ meta?: { images?: Record<string, string | null> } }>(token, `/files/${fileKey}/images`, deps)).meta?.images ?? {};
  } catch (e) {
    return { images: {}, skipped: refs.length, tooLarge: [], note: e instanceof FigmaError ? e.message : "Figma didn't return the images." };
  }
  const tooLarge: string[] = [];
  const images: Record<string, string> = {};
  let skipped = 0;
  let total = 0;
  const todo = refs.slice(0, FIGMA_IMAGE_LIMITS.maxImages);
  skipped += refs.length - todo.length;
  const one = async (ref: string) => {
    const url = urls[ref];
    let host = "";
    try {
      host = url ? new URL(url).hostname : "";
    } catch {
      /* invalid */
    }
    if (!url || !url.startsWith("https://") || !IMAGE_HOST.test(host)) return void skipped++;
    try {
      const res = await deps.fetch(url, { redirect: "error", signal: AbortSignal.timeout(FIGMA_TIMEOUT_MS) });
      if (!res.ok) return void skipped++;
      const bytes = Buffer.from(await readCapped(res, FIGMA_IMAGE_LIMITS.maxBytes, true));
      const kind = sniffImage(bytes);
      if (!kind || total + bytes.length > FIGMA_IMAGE_LIMITS.totalBytes) return void skipped++;
      total += bytes.length;
      images[ref] = await deps.store(bytes, kind.ext, kind.type);
    } catch (e) {
      // A full-resolution original (designers often drop in 10 MB photos): rendered smaller instead.
      if (e instanceof FigmaError && e.code === "FIGMA_TOO_LARGE") tooLarge.push(ref);
      else skipped++;
    }
  };
  for (let i = 0; i < todo.length; i += 4) await Promise.all(todo.slice(i, i + 4).map(one));
  return { images, skipped, tooLarge };
}

/**
 * Oversized photos: one Figma read renders those picture layers at 2× their displayed size as
 * JPEG (cropped like the design), which is far smaller than the original. ref → stored URL.
 */
export async function renderFigmaImages(token: string, fileKey: string, nodeByRef: Record<string, string>, deps: ImageCopyDeps): Promise<Record<string, string>> {
  const entries = Object.entries(nodeByRef).slice(0, 10);
  if (!entries.length) return {};
  let urls: Record<string, string | null>;
  try {
    urls = (await figmaGet<{ images?: Record<string, string | null> }>(token, `/images/${fileKey}?ids=${encodeURIComponent(entries.map(([, id]) => id).join(","))}&format=jpg&scale=2`, deps)).images ?? {};
  } catch {
    return {};
  }
  const out: Record<string, string> = {};
  await Promise.all(
    entries.map(async ([ref, id]) => {
      const url = urls[id];
      try {
        if (!url || !url.startsWith("https://") || !IMAGE_HOST.test(new URL(url).hostname)) return;
        const res = await deps.fetch(url, { redirect: "error", signal: AbortSignal.timeout(FIGMA_TIMEOUT_MS) });
        if (!res.ok) return;
        const bytes = Buffer.from(await readCapped(res, FIGMA_IMAGE_LIMITS.maxBytes, true));
        const kind = sniffImage(bytes);
        if (kind) out[ref] = await deps.store(bytes, kind.ext, kind.type);
      } catch {
        /* stays a placeholder */
      }
    }),
  );
  return out;
}
