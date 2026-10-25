import { ApiGatewayManagementApiClient, PostToConnectionCommand } from "@aws-sdk/client-apigatewaymanagementapi";
import type { Finding, GateReportView } from "@codaq/core";
import { env } from "./env.js";

let client: ApiGatewayManagementApiClient | null = null;
function api() {
  client ??= new ApiGatewayManagementApiClient({ endpoint: env.wsEndpoint });
  return client;
}

export type ServerMessage =
  | { type: "status"; generationId: string; stage: "routing" | "generating"; model?: string; modelLabel?: string; mode?: "chat" | "agent" }
  | { type: "delta"; generationId: string; text: string; costMicro: number }
  | {
      type: "done";
      generationId: string;
      chargedMicro: number;
      balanceMicro: number;
      files: string[];
      stopped?: "balance" | "user" | "limit";
      mode?: "chat" | "agent";
      message?: string;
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
    }
  | { type: "error"; generationId?: string; code: string; message: string; balanceMicro?: number }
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
  | { type: "secret_resolved"; generationId: string; requestId: string; name: string; saved: boolean };

/** Returns false if the client is gone (closed tab) so the caller can stop paying for tokens. */
export async function send(connectionId: string, msg: ServerMessage): Promise<boolean> {
  try {
    await api().send(new PostToConnectionCommand({ ConnectionId: connectionId, Data: Buffer.from(JSON.stringify(msg)) }));
    return true;
  } catch (e) {
    if ((e as { name?: string }).name === "GoneException") return false;
    console.warn("ws send failed", e);
    return true;
  }
}
