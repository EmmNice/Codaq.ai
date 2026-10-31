/**
 * Live tasks: lets the editor come back to a task that is still running.
 *
 * A task's events used to go only to the WebSocket connection that started it, so leaving the
 * page (or a phone killing the socket in the background) lost the build from view. Now:
 *  - the WS handler records the task when it is queued (`startLive`): a pointer on the project
 *    (PROJECT#id / LIVE) and the task record (LIVE#generationId / LIVE),
 *  - `lib/ws.send` delivers every task event to all connections attached to the task, and keeps
 *    what a returning editor needs: the activity feed so far, the stage, and the request (key,
 *    permission, question) the task is waiting on,
 *  - an editor that opens the project sends {action:"subscribe"} and gets a `resume` snapshot,
 *    then the remaining events like the original tab,
 *  - the pointer is removed when the task ends (done/error), and expires on its own if a worker
 *    dies without a word.
 */
import { DeleteCommand, GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";
import { applyStep, type TimelineItem, type TimelineStep } from "@codaq/core";
import { compactTimeline } from "../agent/timeline-events.js";

/** Longer than any task can run (worker timeout 15 min + settle). */
export const LIVE_MAX_MS = 20 * 60_000;
/** The activity feed is one-liners, a chat answer is text: cap what's kept for a returning editor. */
const MAX_TRANSCRIPT = 120_000;
const MAX_CONNECTIONS = 8;

const pointerKey = (projectId: string) => ({ PK: `PROJECT#${projectId}`, SK: "LIVE" });
const liveKey = (generationId: string) => ({ PK: `LIVE#${generationId}`, SK: "LIVE" });

export interface ActiveTask {
  generationId: string;
  prompt: string;
  startedAt: string;
}

export interface LiveTask extends ActiveTask {
  projectId: string;
  sub: string;
  conns: string[];
  transcript: string;
  /** The task timeline so far (details trimmed). */
  timeline?: TimelineItem[];
  mode?: "chat" | "agent";
  stage?: string;
  modelLabel?: string;
  /** Requests the task is waiting on, by kind, as the original event. */
  pending?: Record<string, Record<string, unknown>>;
  finished?: boolean;
}

export async function startLive(t: { generationId: string; projectId: string; sub: string; prompt: string; connectionId: string; /** Long-task parts: every editor following the previous part. */ alsoConnections?: string[] }): Promise<void> {
  const startedAt = nowIso();
  const ttl = ttlIn(LIVE_MAX_MS / 1000 + 600);
  await Promise.all([
    ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...pointerKey(t.projectId), generationId: t.generationId, prompt: t.prompt.slice(0, 4000), startedAt, ttl } })),
    ddb.send(
      new PutCommand({
        TableName: env.tableName,
        Item: { ...liveKey(t.generationId), projectId: t.projectId, sub: t.sub, generationId: t.generationId, prompt: t.prompt.slice(0, 4000), startedAt, conns: [...new Set([t.connectionId, ...(t.alsoConnections ?? [])])].filter(Boolean).slice(-MAX_CONNECTIONS), transcript: "", ttl },
      }),
    ),
  ]);
}

const fresh = (startedAt: unknown) => typeof startedAt === "string" && Date.now() - Date.parse(startedAt) < LIVE_MAX_MS;

/** The task running on a project right now, if any. */
export async function activeTask(projectId: string): Promise<ActiveTask | null> {
  const p = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: pointerKey(projectId), ConsistentRead: true }))).Item;
  if (!p || !fresh(p.startedAt)) return null;
  return { generationId: String(p.generationId), prompt: String(p.prompt ?? ""), startedAt: String(p.startedAt) };
}

/** Attaches a connection to the project's running task. Returns the snapshot to resume from. */
export async function attach(projectId: string, connectionId: string): Promise<LiveTask | null> {
  const a = await activeTask(projectId);
  if (!a) return null;
  try {
    const r = await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: liveKey(a.generationId),
        UpdateExpression: "SET conns = list_append(if_not_exists(conns, :e), :c)",
        ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(finished) OR finished = :f)",
        ExpressionAttributeValues: { ":e": [], ":c": [connectionId], ":f": false },
        ReturnValues: "ALL_NEW",
      }),
    );
    const t = r.Attributes as LiveTask;
    // Keep the list short: oldest connections are the likeliest to be gone.
    if (t.conns.length > MAX_CONNECTIONS) {
      t.conns = [...new Set(t.conns)].slice(-MAX_CONNECTIONS);
      await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: liveKey(a.generationId), UpdateExpression: "SET conns = :c", ExpressionAttributeValues: { ":c": t.conns } })).catch(() => undefined);
    }
    return t;
  } catch {
    return null; // finished between the two reads
  }
}

// ── Worker side (used by lib/ws.send) ──────────────────────────────────────────────────────

interface Local {
  conns: string[];
  readAt: number;
  gone: Set<string>;
  transcript: string;
  timeline: TimelineItem[];
  timelineDirty?: boolean;
  dirty: Record<string, unknown>;
  timer: ReturnType<typeof setTimeout> | null;
  missing: boolean;
}
const local = new Map<string, Local>();
const REREAD_MS = 3_000;

function state(generationId: string): Local {
  let s = local.get(generationId);
  if (!s) {
    s = { conns: [], readAt: 0, gone: new Set(), transcript: "", timeline: [], dirty: {}, timer: null, missing: false };
    local.set(generationId, s);
  }
  return s;
}

/** Every connection that should get this task's events (re-read every few seconds). */
export async function targets(generationId: string, origin: string): Promise<string[]> {
  const s = state(generationId);
  if (!s.missing && Date.now() - s.readAt > REREAD_MS) {
    s.readAt = Date.now();
    try {
      const it = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: liveKey(generationId), ProjectionExpression: "conns, transcript, timeline" }))).Item;
      if (!it) s.missing = true; // tasks started before live records existed, tests
      else {
        s.conns = (it.conns as string[] | undefined) ?? [];
        if (!s.transcript && typeof it.transcript === "string") s.transcript = it.transcript;
        if (!s.timeline.length && Array.isArray(it.timeline)) s.timeline = it.timeline as TimelineItem[];
      }
    } catch {
      /* keep the last known list */
    }
  }
  return [...new Set([origin, ...s.conns])].filter((c) => c && !s.gone.has(c));
}

export function markGone(generationId: string, connectionId: string) {
  state(generationId).gone.add(connectionId);
}

const flushSoon = (generationId: string) => {
  const s = state(generationId);
  if (s.missing || s.timer) return;
  s.timer = setTimeout(() => void flush(generationId), 1_200);
};

async function flush(generationId: string): Promise<void> {
  const s = state(generationId);
  if (s.timer) clearTimeout(s.timer);
  s.timer = null;
  if (s.missing) return;
  const fields: Record<string, unknown> = { transcript: s.transcript, updatedAt: nowIso(), ...(s.timelineDirty ? { timeline: compactTimeline(s.timeline, 100_000) } : {}), ...s.dirty };
  s.timelineDirty = false;
  s.dirty = {};
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  const sets = Object.entries(fields).map(([k, v], i) => {
    names[`#f${i}`] = k;
    values[`:v${i}`] = v;
    return `#f${i} = :v${i}`;
  });
  await ddb
    .send(new UpdateCommand({ TableName: env.tableName, Key: liveKey(generationId), UpdateExpression: `SET ${sets.join(", ")}`, ConditionExpression: "attribute_exists(PK)", ExpressionAttributeNames: names, ExpressionAttributeValues: values }))
    .catch(() => undefined);
}

const PENDING: Record<string, string> = { permission_request: "permission", question: "question", secret_request: "secret", details_request: "details" };
const RESOLVED: Record<string, string> = { permission_resolved: "permission", question_resolved: "question", secret_resolved: "secret", details_resolved: "details" };

/** Keeps what a returning editor needs, from each event the worker sends. */
export async function record(msg: { type: string; generationId?: string; [k: string]: unknown }): Promise<void> {
  const id = msg.generationId;
  if (!id) return;
  const s = state(id);
  if (msg.type === "delta" && typeof msg.text === "string") {
    s.transcript += msg.text;
    if (s.transcript.length > MAX_TRANSCRIPT) {
      // Keep the start (the plan) and the latest activity.
      s.transcript = s.transcript.slice(0, 20_000) + "\n" + s.transcript.slice(-(MAX_TRANSCRIPT - 21_000));
    }
    flushSoon(id);
    return;
  }
  if (msg.type === "step" && msg.step) {
    s.timeline = applyStep(s.timeline, msg.step as TimelineStep);
    s.timelineDirty = true;
    flushSoon(id);
    return;
  }
  if (msg.type === "status") {
    Object.assign(s.dirty, { stage: msg.stage, ...(msg.mode ? { mode: msg.mode } : {}), ...(msg.modelLabel ? { modelLabel: msg.modelLabel } : {}) });
    return flush(id);
  }
  if (PENDING[msg.type]) {
    const pending = { ...((s.dirty.pending as Record<string, unknown>) ?? (await currentPending(id))), [PENDING[msg.type]!]: msg };
    s.dirty.pending = pending;
    return flush(id);
  }
  if (RESOLVED[msg.type]) {
    const pending = { ...((s.dirty.pending as Record<string, unknown>) ?? (await currentPending(id))) };
    delete pending[RESOLVED[msg.type]!];
    s.dirty.pending = pending;
    return flush(id);
  }
  if (msg.type === "done" || msg.type === "error") await finish(id);
}

async function currentPending(generationId: string): Promise<Record<string, unknown>> {
  const it = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: liveKey(generationId), ProjectionExpression: "pending" })).catch(() => null))?.Item;
  return (it?.pending as Record<string, unknown> | undefined) ?? {};
}

/** The task ended: the project no longer has a live task (the record stays briefly for late tabs). */
export async function finish(generationId: string): Promise<void> {
  const s = state(generationId);
  s.dirty.finished = true;
  await flush(generationId);
  const it = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: liveKey(generationId), ProjectionExpression: "projectId" })).catch(() => null))?.Item;
  if (it?.projectId) {
    await ddb
      .send(new DeleteCommand({ TableName: env.tableName, Key: pointerKey(String(it.projectId)), ConditionExpression: "generationId = :g", ExpressionAttributeValues: { ":g": generationId } }))
      .catch(() => undefined); // a newer task already took the project
  }
  local.delete(generationId);
}
