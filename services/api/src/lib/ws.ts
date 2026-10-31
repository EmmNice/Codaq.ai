import type { TimelineItem, TimelineStep } from "@codaq/core";
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from "@aws-sdk/client-apigatewaymanagementapi";
import type { Finding, GateReportView } from "@codaq/core";
import { env } from "./env.js";
import { markGone, record, targets } from "./live.js";

let client: ApiGatewayManagementApiClient | null = null;
function api() {
  client ??= new ApiGatewayManagementApiClient({ endpoint: env.wsEndpoint });
  return client;
}

export type ServerMessage =
  | { type: "status"; generationId: string; stage: "routing" | "generating"; model?: string; modelLabel?: string; mode?: "chat" | "agent" }
  | { type: "delta"; generationId: string; text: string; costMicro: number }
  /** The task timeline (@codaq/core timeline): narration, reasoning, tool rows with details. */
  | { type: "step"; generationId: string; step: TimelineStep }
  /** A Stop was received; the task stops at its next step. */
  | { type: "stop_ack"; generationId: string }
  | {
      type: "done";
      generationId: string;
      chargedMicro: number;
      balanceMicro: number;
      files: string[];
      stopped?: "balance" | "user" | "limit" | "time";
      mode?: "chat" | "agent";
      message?: string;
      /** Long tasks: this part ran out of time and the task carries on as `generationId` (a resume follows). */
      continues?: { generationId: string; part: number; maxParts: number };
      /** Security gate report for the saved files (chat-mode replies keep the older { findings, summary }). */
      security?: GateReportView | { findings: Finding[]; summary: { high: number; medium: number; low: number } };
      /** Verified by the platform after the reply (build check), never claimed by the model. */
      checks?: {
        build: { status: "passed" | "failed" | "not-applicable"; errors: string[]; warnings: number };
        skippedPaths?: string[];
        verification?: { ok: boolean; failures: string[] };
        evidence?: { commands: { command: string; exitCode: number }[]; servers: { command: string; ok: boolean }[]; http: { path: string; status: number }[]; browserVerified: boolean };
        toolCalls?: number;
        repairRounds?: number;
        stopped?: string;
        stopDetail?: string;
      };
      intent?: string;
      /** Phased build: this run was a phase (or the plan), its result and the project's progress. */
      phase?: PhaseInfo;
    }
  | { type: "error"; generationId?: string; code: string; message: string; draftId?: string; balanceMicro?: number }
  | { type: "balance"; balanceMicro: number }
  /** The customer's own API key (BYOK) was refused: out of credit, revoked, no permission. */
  | { type: "byok_problem"; generationId: string; provider: string; code: string; message: string }
  /** Informational message shown above the conversation (e.g. a secret was masked). */
  | { type: "notice"; generationId: string; message: string; /** Set when it is about a pending request_secret box. */ requestId?: string }
  /** Mid-task messages the agent has now applied (client ids). */
  | { type: "steer_ack"; generationId: string; ids: string[] }
  /** The agent wants to do something sensitive and is waiting for the user's decision. */
  | { type: "permission_request"; generationId: string; requestId: string; kind: string; title: string; detail: string; expiresAt: string }
  /** A permission request was settled (by the user, by autonomous mode, or because time ran out). */
  | { type: "permission_resolved"; generationId: string; requestId: string; decision: "approved" | "denied" | "timeout"; auto?: boolean }
  /** The agent asks the user a question; their next message answers it. */
  | { type: "question"; generationId: string; requestId: string; question: string; options: string[]; expiresAt: string }
  | { type: "question_resolved"; generationId: string; requestId: string; answered: boolean }
  /** The agent needs a secret (API key); the editor shows a secure box. The value goes back as {action:"secret"}. */
  | { type: "secret_request"; generationId: string; requestId: string; name: string; description: string; link?: string; expiresAt: string }
  | { type: "secret_resolved"; generationId: string; requestId: string; name: string; saved: boolean }
  /** Ask first (capability askBusinessDetails): name, address, phone… with a countdown before placeholders. */
  | { type: "details_request"; generationId: string; requestId: string; fields: { key: string; label: string; hint: string; value: string }[]; seconds: number; expiresAt: string }
  | { type: "details_resolved"; generationId: string; requestId: string; outcome: "provided" | "skipped" | "timeout" }
  /** livePreview: the task's latest checkpoint builds; the editor fetches it (GET /projects/{id}/drafts/{draftId}). */
  | { type: "preview_ready"; generationId: string; draftId: string; seq: number }
  /** Answer to {action:"subscribe"}: the task running on the project, so far. */
  | {
      type: "resume";
      generationId: string;
      projectId: string;
      prompt: string;
      startedAt: string;
      mode?: "chat" | "agent";
      stage?: string;
      modelLabel?: string;
      transcript: string;
      timeline?: TimelineItem[];
      pending: Record<string, unknown>[];
    }
  /** Answer to {action:"subscribe"}: nothing is running on the project. */
  | { type: "idle"; projectId: string };

/** One connection only (answers to the connection's own request). False when it is gone. */
/** Phased build progress, sent with done (and saved on the generation). */
export interface PhaseInfo {
  kind: "plan" | "phase";
  /** The phase this run built (absent for the plan). */
  n?: number;
  title?: string;
  passed?: boolean;
  total: number;
  phases: { n: number; title: string; detail: string; done: boolean }[];
  /** "Phase 3 of 6 in progress. Phases 1-2 done." */
  status: string;
  mode: "auto" | "ask";
  /** The phase to build next (the editor offers it in "ask" mode; "auto" starts it). */
  next?: { n: number; title: string };
  /** Auto mode: the next phase (or a retry) has been queued as this generation. */
  queued?: string;
  /** Plain test results of this phase. */
  tests?: string[];
  costMicro?: number;
  totalMicro?: number;
  /** Before a large build: the expected cost range and its share of the balance. */
  estimate?: { lowMicro: number; highMicro: number; text: string };
}

/** Pause before re-sending after a GoneException (a live connection can get one briefly). */
export const GONE_RETRY_MS = 1_000;

export async function sendTo(connectionId: string, msg: ServerMessage): Promise<boolean> {
  // Background tasks (the Monitoring Agent) have no starting connection.
  if (!connectionId) return false;
  const post = () => api().send(new PostToConnectionCommand({ ConnectionId: connectionId, Data: Buffer.from(JSON.stringify(msg)) }));
  const gone = (e: unknown) => (e as { name?: string }).name === "GoneException";
  try {
    await post();
    return true;
  } catch (e) {
    if (!gone(e)) {
      console.warn("ws send failed", e);
      return true;
    }
  }
  // API Gateway answered "gone" for a connection that was still open (live, small acceptance
  // 2026-10-30: one 410 on a step, the same editor got the next part's "done" 9 minutes later),
  // and a gone connection gets nothing more from the task. One retry tells a blip from a real close.
  await new Promise((r) => setTimeout(r, GONE_RETRY_MS));
  try {
    await post();
    console.log(JSON.stringify({ event: "WS_GONE_RECOVERED", connectionId, type: msg.type }));
    return true;
  } catch (e) {
    if (gone(e)) return false;
    console.warn("ws send failed", e);
    return true;
  }
}

/**
 * Sends a task event. Events that belong to a task (they carry a generationId) go to every editor
 * attached to it, not just the one that started it, and are recorded so an editor that comes back
 * later can catch up (lib/live.ts). Returns false only when nobody received it.
 */
export async function send(connectionId: string, msg: ServerMessage): Promise<boolean> {
  const generationId = "generationId" in msg && msg.generationId ? msg.generationId : null;
  if (!generationId) return sendTo(connectionId, msg);
  const to = await targets(generationId, connectionId).catch(() => [connectionId]);
  const results = await Promise.all(
    to.map(async (c) => {
      const delivered = await sendTo(c, msg);
      if (!delivered && c) {
        // A connection API Gateway calls gone gets nothing more from this task. Logged, so a client
        // that missed the end of a task can be traced (eval board-gates "stuck", 2026-10-30).
        console.log(JSON.stringify({ event: "WS_GONE", generationId, connectionId: c, type: msg.type }));
        markGone(generationId, c);
      }
      return delivered;
    }),
  );
  // The end of a task: who it reached. A "done" that reached nobody is recovered by the clients'
  // watchdog (they reload the saved task), but should be rare.
  if (msg.type === "done" || msg.type === "error") {
    console.log(JSON.stringify({ event: "WS_FINAL", generationId, type: msg.type, targets: to.length, delivered: results.filter(Boolean).length, origin: connectionId, originTargeted: to.includes(connectionId), bytes: JSON.stringify(msg).length }));
  }
  await record(msg as { type: string; generationId: string }).catch((e) => console.warn("live record failed", (e as Error).name));
  return results.some(Boolean);
}
