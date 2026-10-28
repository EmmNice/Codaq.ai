/**
 * Figma REST API adapter (https://www.figma.com/developers/api).
 *
 * Only api.figma.com is ever contacted: the host is fixed here and the file key / node id come
 * from parseFigmaUrl (validated characters), so user input can't redirect the request. The
 * user's personal access token is stored encrypted like other integrations (http/deploy.ts,
 * provider "figma"), decrypted only for the call, and never logged or given to a model.
 */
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
  ) {
    super(message);
  }
}

export interface FigmaDeps {
  fetch: typeof fetch;
}
const defaultDeps: FigmaDeps = { fetch: (...a) => fetch(...a) };

async function readCapped(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > max) throw new FigmaError("FIGMA_TOO_LARGE", 413, "This Figma frame is too large to import. Select a smaller frame and copy its link.");
  if (!res.body) return "";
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
  return Buffer.concat(chunks).toString("utf8");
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
  if (res.status === 429) throw new FigmaError("FIGMA_RATE_LIMITED", 429, "Figma is limiting requests right now. Try again in a minute.");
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
  let nodeId = ref.nodeId;
  let fileName = "";
  if (!nodeId) {
    const file = await figmaGet<{ name?: string; document?: { children?: { type: string; children?: FigmaNode[] }[] } }>(token, `/files/${ref.fileKey}?depth=2`, deps);
    fileName = file.name ?? "";
    const page = file.document?.children?.find((c) => c.type === "CANVAS");
    const frame = page?.children?.find((c) => FRAME_TYPES.has(c.type) && c.visible !== false);
    if (!frame) throw new FigmaError("FIGMA_NO_FRAME", 400, "That file's first page has no frames. In Figma, select the frame to import and copy its link.");
    nodeId = frame.id;
  }
  const res = await figmaGet<{ name?: string; nodes?: Record<string, { document?: FigmaNode } | null> }>(token, `/files/${ref.fileKey}/nodes?ids=${encodeURIComponent(nodeId)}&geometry=paths`, deps);
  const node = res.nodes?.[nodeId]?.document;
  if (!node) throw new FigmaError("FIGMA_NOT_FOUND", 404, "Figma couldn't find that frame. Copy the link again from Figma (right-click the frame → Copy link to selection).");
  if (node.type === "CANVAS" || node.type === "DOCUMENT") throw new FigmaError("FIGMA_NO_FRAME", 400, "That link points to a whole page. Select a single frame in Figma and copy its link.");
  return { fileName: res.name ?? fileName, node };
}
