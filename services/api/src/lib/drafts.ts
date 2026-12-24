/**
 * Drafts and checkpoints: an agent task's work that isn't (yet) the project's current version.
 *
 * Proven pattern (Replit checkpoints, Lovable/Bolt version history): every agent run is
 * recoverable, and a broken result never replaces the version that worked.
 *
 *   checkpoint   saved while the task runs (throttled): the live preview reads it, and a crashed or
 *                timed-out task leaves it behind as recoverable work
 *   failed       the task finished but its required checks (build, runtime) still fail while the
 *                project's last version worked: the project keeps that version; the work is here
 *   interrupted  a checkpoint the task never finished (worker stopped or crashed)
 *
 * A draft holds the full file map plus the version it was based on, so "Apply anyway" replays its
 * changes onto the latest files with the same three-way merge agent saves use (lib/merge.ts),
 * never overwriting edits made since. Drafts are never published; they expire after 30 days.
 */
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { buildApp } from "@codaq/core/preview";
import { ddb, ttlIn } from "./db.js";
import { env } from "./env.js";
import { mergeTaskChanges, type FileMap } from "./merge.js";
import { HttpError } from "./http.js";

/** "step": a Build Board checkpoint after a plan step ("Revert to here"); never listed as a draft. */
export type DraftKind = "checkpoint" | "failed" | "interrupted" | "step";

export interface DraftMeta {
  draftId: string;
  projectId: string;
  /** The task that produced it (the last one that worked on it). */
  generationId: string;
  kind: DraftKind;
  /** Project version the files are based on (the merge base when applying). */
  baseVersion: number;
  /** Required checks that still fail (empty for a checkpoint that hasn't been checked). */
  failures: string[];
  /** Paths the task changed or deleted relative to its base. */
  changed: string[];
  prompt: string;
  /** Who ran the task (a collaborator may differ from the owner). */
  sub: string;
  createdAt: string;
  updatedAt: string;
  /** Checkpoint sequence number (increases with each save during a task). */
  seq: number;
}
export interface Draft extends DraftMeta {
  files: FileMap;
}

export const DRAFT_TTL_DAYS = 30;
const MAX_LISTED = 20;

export interface DraftStore {
  put(owner: string, d: Draft): Promise<void>;
  get(owner: string, projectId: string, draftId: string): Promise<Draft | null>;
  meta(projectId: string, draftId: string): Promise<DraftMeta | null>;
  list(projectId: string): Promise<DraftMeta[]>;
  remove(owner: string, projectId: string, draftId: string): Promise<void>;
  /** Changes a draft's kind (a checkpoint left by a crashed task becomes "interrupted"). */
  mark(projectId: string, draftId: string, kind: DraftKind): Promise<void>;
}

let s3: S3Client | null = null;
const objectKey = (owner: string, projectId: string, draftId: string) => `projects/${owner}/${projectId}/drafts/${draftId.replace(/[^\w-]/g, "")}.json`;
const itemKey = (projectId: string, draftId: string) => ({ PK: `PROJECT#${projectId}`, SK: `DRAFT#${draftId}` });

/** S3 holds the files (encrypted), DynamoDB the small record used for listing. */
export const s3Drafts: DraftStore = {
  async put(owner, d) {
    s3 ??= new S3Client({});
    const { files, ...meta } = d;
    await s3.send(new PutObjectCommand({ Bucket: env.bucketName, Key: objectKey(owner, d.projectId, d.draftId), Body: JSON.stringify(files), ContentType: "application/json", ServerSideEncryption: "AES256" }));
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...itemKey(d.projectId, d.draftId), type: "DRAFT", owner, ...meta, ttl: ttlIn(DRAFT_TTL_DAYS * 86400) } }));
  },
  async get(owner, projectId, draftId) {
    const meta = await this.meta(projectId, draftId);
    if (!meta) return null;
    s3 ??= new S3Client({});
    try {
      const r = await s3.send(new GetObjectCommand({ Bucket: env.bucketName, Key: objectKey(owner, projectId, draftId) }));
      return { ...meta, files: JSON.parse(await r.Body!.transformToString()) as FileMap };
    } catch (e) {
      if ((e as { name?: string }).name === "NoSuchKey") return null;
      throw e;
    }
  },
  async meta(projectId, draftId) {
    const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: itemKey(projectId, draftId), ConsistentRead: true }));
    return r.Item ? toMeta(r.Item) : null;
  },
  async list(projectId) {
    const r = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :d)", ExpressionAttributeValues: { ":pk": `PROJECT#${projectId}`, ":d": "DRAFT#" } }));
    return (r.Items ?? []).map(toMeta).filter((d) => d.kind !== "step").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, MAX_LISTED);
  },
  async mark(projectId, draftId, kind) {
    await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: itemKey(projectId, draftId), UpdateExpression: "SET #k = :k, updatedAt = :u", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeNames: { "#k": "kind" }, ExpressionAttributeValues: { ":k": kind, ":u": new Date().toISOString() } }));
  },
  async remove(owner, projectId, draftId) {
    s3 ??= new S3Client({});
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: itemKey(projectId, draftId) }));
    await s3.send(new DeleteObjectCommand({ Bucket: env.bucketName, Key: objectKey(owner, projectId, draftId) })).catch(() => undefined);
  },
};

function toMeta(i: Record<string, unknown>): DraftMeta {
  return {
    draftId: String(i.draftId),
    projectId: String(i.projectId),
    generationId: String(i.generationId),
    kind: (i.kind as DraftKind) ?? "checkpoint",
    baseVersion: Number(i.baseVersion ?? 0),
    failures: Array.isArray(i.failures) ? (i.failures as string[]) : [],
    changed: Array.isArray(i.changed) ? (i.changed as string[]) : [],
    prompt: String(i.prompt ?? ""),
    sub: String(i.sub ?? ""),
    createdAt: String(i.createdAt ?? ""),
    updatedAt: String(i.updatedAt ?? i.createdAt ?? ""),
    seq: Number(i.seq ?? 0),
  };
}

/** A web app whose preview build has an entry. Other projects have no build to check. */
export function isWebApp(files: FileMap): boolean {
  return Boolean(buildApp(files, "preview").entry);
}

/**
 * Checks a result must pass to become the current version: the build, and (when the browser
 * check ran on these files) that it renders without crashing. Design review, feature tests and
 * layout findings are advice, not gates.
 */
export function requiredFailures(files: FileMap, report?: Record<string, unknown> | null): string[] {
  const out: string[] = [];
  if (isWebApp(files)) {
    out.push(...buildApp(files, "preview").errors.slice(0, 10).map((e) => `${e.file}: ${e.message}`));
    const browser = report?.browser as { rendered?: boolean; pageErrors?: string[] } | undefined;
    if (!out.length && browser) {
      if (browser.rendered === false) out.push("The app renders nothing in the browser (blank page).");
      out.push(...(browser.pageErrors ?? []).slice(0, 3).map((e) => `runtime error: ${String(e).split("\n")[0]}`));
    }
  }
  const backend = report?.backend as { failures?: string[] } | undefined;
  out.push(...(backend?.failures ?? []).slice(0, 3));
  return out;
}

/**
 * Hold the result as a draft instead of saving it? Only when the project had a working version to
 * protect (it built) and the result fails a required check. A project that was already broken, or
 * empty, gets the result saved as before: there's nothing better to keep.
 */
export function draftDecision(input: { startFiles: FileMap; files: FileMap; report?: Record<string, unknown> | null; userStopped: boolean }): { hold: boolean; failures: string[] } {
  if (input.userStopped) return { hold: false, failures: [] };
  const failures = requiredFailures(input.files, input.report);
  if (!failures.length) return { hold: false, failures };
  const startWorked = Object.keys(input.startFiles).length > 0 && isWebApp(input.startFiles) && buildApp(input.startFiles, "preview").errors.length === 0;
  return { hold: startWorked, failures };
}

/**
 * Saves the task's work at most every `everyMs` while it runs (and on demand). The live preview
 * reads the latest checkpoint; a crash leaves it as an interrupted draft.
 */
export class Checkpointer {
  private lastAt = Number.NEGATIVE_INFINITY;
  private lastSig = "";
  private pending: Promise<void> | null = null;
  seq = 0;
  constructor(
    private readonly save: (seq: number) => Promise<void>,
    private readonly signature: () => string,
    private readonly everyMs = 15_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Saves if enough time passed and something changed. Returns whether it saved. */
  async maybe(force = false): Promise<boolean> {
    if (this.pending) await this.pending.catch(() => undefined);
    const sig = this.signature();
    if (sig === this.lastSig) return false;
    if (!force && this.now() - this.lastAt < this.everyMs) return false;
    this.lastAt = this.now();
    this.lastSig = sig;
    const seq = ++this.seq;
    this.pending = this.save(seq);
    try {
      await this.pending;
      return true;
    } catch (e) {
      this.lastSig = ""; // retry next time
      console.warn("checkpoint not saved", (e as Error).name);
      return false;
    } finally {
      this.pending = null;
    }
  }
}

/** A cheap signature of the files a task changed (for "has anything changed since?"). */
export function filesSignature(files: FileMap, paths: Iterable<string>): string {
  let h = 0;
  for (const p of [...paths].sort()) {
    const s = `${p}\u0000${files[p] ?? "\u0001deleted"}`;
    for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  }
  return `${h}`;
}

/**
 * "Apply anyway": a draft's changes replayed onto the project's latest files (three-way merge on
 * the version the draft was based on), saved as a new version guarded by `expectedVersion`.
 * Edits the user made since win on conflict, exactly like an agent task's own save.
 */
export async function applyDraft(
  owner: string,
  projectId: string,
  draftId: string,
  deps: { drafts: DraftStore; current: () => Promise<{ version: number; files: Record<string, string> }>; versionFiles: (v: number) => Promise<Record<string, string>>; save: (files: Record<string, string>, expectedVersion: number) => Promise<number>; validate?: (files: Record<string, string>) => Record<string, string>; isConflict: (e: unknown) => boolean },
): Promise<{ version: number; conflicts: string[]; applied: string[] }> {
  const draft = await deps.drafts.get(owner, projectId, draftId);
  if (!draft) throw new HttpError(404, "DRAFT_NOT_FOUND", "That draft no longer exists (it may have been applied or discarded).");
  for (let attempt = 0; ; attempt++) {
    const cur = await deps.current();
    const base = draft.baseVersion === cur.version ? cur.files : await deps.versionFiles(draft.baseVersion);
    const merged = mergeTaskChanges(base, draft.files, cur.files);
    try {
      const version = await deps.save(deps.validate ? deps.validate(merged.files) : merged.files, cur.version);
      await deps.drafts.remove(owner, projectId, draftId);
      return { version, conflicts: merged.conflicts, applied: merged.applied };
    } catch (e) {
      if (!deps.isConflict(e) || attempt >= 2) throw e;
    }
  }
}
