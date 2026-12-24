import type { BuildChecks, SecurityReport } from "./api";
import type { BoardControlInput, TimelineItem, TimelineStep } from "@codaq/core";
import { idToken } from "./auth";
import { config } from "./config";
import { OFFLINE_MESSAGE } from "./errors";

/** Messages from the generation WebSocket (mirrors apps/web/src/lib/ws-client.ts). */
export type ServerMessage =
  | { type: "status"; generationId: string; stage: "routing" | "generating"; model?: string; modelLabel?: string; mode?: "chat" | "agent" }
  | { type: "delta"; generationId: string; text: string; costMicro: number }
  | { type: "step"; generationId: string; step: TimelineStep }
  | { type: "stop_ack"; generationId: string }
  | {
      type: "done";
      generationId: string;
      chargedMicro: number;
      balanceMicro: number;
      files: string[];
      stopped?: "balance" | "user" | "limit" | "time";
      /** Long tasks: this part ran out of time; the task carries on as `generationId` (a resume follows). */
      continues?: { generationId: string; part: number; maxParts: number };
      mode?: "chat" | "agent";
      message?: string;
      security?: SecurityReport;
      checks?: BuildChecks;
    }
  | { type: "error"; generationId?: string; code: string; message: string; balanceMicro?: number }
  /** `requestId`: the notice is about a pending secret request (expired, couldn't save…). */
  | { type: "notice"; generationId: string; message: string; requestId?: string }
  | { type: "steer_ack"; generationId: string; ids: string[] }
  | { type: "permission_request"; generationId: string; requestId: string; kind: string; title: string; detail: string; expiresAt: string }
  | { type: "permission_resolved"; generationId: string; requestId: string; decision: "approved" | "denied" | "timeout"; auto?: boolean }
  | { type: "question"; generationId: string; requestId: string; question: string; options: string[]; expiresAt: string }
  | { type: "question_resolved"; generationId: string; requestId: string; answered: boolean }
  /** The agent needs an API key; the value goes back as {action:"secret"} and is stored encrypted server-side. */
  | { type: "secret_request"; generationId: string; requestId: string; name: string; description: string; link?: string; expiresAt: string }
  | { type: "secret_resolved"; generationId: string; requestId: string; name: string; saved: boolean }
  /** The customer's own API key was refused (out of credit, revoked, model gone). */
  | { type: "byok_problem"; generationId: string; provider: string; code: string; message: string }
  /** The task running on the project, so far (answer to subscribe, sent again after each reconnect). */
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
      pending: ({ type: "permission_request" | "question" | "secret_request" } & Record<string, unknown>)[];
    }
  /** Nothing is running on the project (answer to subscribe). */
  | { type: "idle"; projectId: string };

export type ClientMessage =
  | { action: "generate"; projectId: string; prompt: string; model: string; fixError?: string; autonomy: "ask" | "auto"; plan?: boolean; spec?: boolean; specTask?: boolean; planFrom?: string; attachments?: string[]; securityFix?: boolean; phase?: { run: number; mode: "auto" | "ask" } }
  | { action: "stop"; generationId: string }
  /** Phased build: auto-continue or ask after each phase. */
  | { action: "phase_mode"; projectId: string; mode: "auto" | "ask" }
  /** Follow a project: the server answers resume (a task is running, with what it did so far) or idle. */
  | { action: "subscribe"; projectId: string }
  | { action: "steer"; generationId: string; clientId: string; text: string }
  | { action: "permission"; generationId: string; requestId: string; decision: "approved" | "denied"; note?: string }
  /** Build Board steering: pause/resume, plan edits, revert to a checkpoint, reject a change. */
  | { action: "board"; generationId: string; clientId: string; control: BoardControlInput }
  /** value null = skip. Never log this message: it carries the secret. */
  | { action: "secret"; generationId: string; requestId: string; value: string | null };

/**
 * One socket per open project. It connects with a fresh ID token (`?token=`, verified by the
 * $connect handler), subscribes to the project, and reconnects the same way after the OS drops it
 * (backgrounding, network change). `onDrop` fires when a connection closes unexpectedly.
 */
export class CodaqSocket {
  private ws: WebSocket | null = null;
  private opening: Promise<WebSocket> | null = null;
  private listeners = new Set<(m: ServerMessage) => void>();
  private closedByUser = false;
  private projectId: string | null = null;

  constructor(private onDrop?: () => void) {}

  onMessage(fn: (m: ServerMessage) => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private open(): Promise<WebSocket> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return Promise.resolve(this.ws);
    if (this.opening) return this.opening;
    this.opening = (async () => {
      const token = await idToken();
      if (!token) throw new Error("Please sign in again.");
      return new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`${config.wsUrl}?token=${encodeURIComponent(token)}`);
        const timer = setTimeout(() => {
          ws.close();
          reject(new Error(OFFLINE_MESSAGE));
        }, 10_000);
        ws.onopen = () => {
          clearTimeout(timer);
          this.ws = ws;
          // The worker sends a task's events to every connection that follows the project, so a
          // reconnect (or reopening the screen) picks a running build back up.
          if (this.projectId) ws.send(JSON.stringify({ action: "subscribe", projectId: this.projectId }));
          resolve(ws);
        };
        ws.onerror = () => {
          clearTimeout(timer);
          reject(new Error(OFFLINE_MESSAGE));
        };
        ws.onclose = () => {
          const wasOpen = this.ws === ws;
          if (wasOpen) this.ws = null;
          if (wasOpen && !this.closedByUser) this.onDrop?.();
        };
        ws.onmessage = (e) => {
          try {
            const msg = JSON.parse(String(e.data)) as ServerMessage;
            this.listeners.forEach((l) => l(msg));
          } catch {
            /* ignore malformed frames */
          }
        };
      });
    })().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  async send(msg: ClientMessage) {
    this.closedByUser = false;
    const ws = await this.open();
    ws.send(JSON.stringify(msg));
  }

  /** Follows this project from now on (connects now, and re-subscribes after every reconnect). */
  watch(projectId: string) {
    this.projectId = projectId;
    void this.open().catch(() => undefined);
  }

  /** Re-opens after the app returns to the foreground so live events keep arriving. */
  async reconnect() {
    if (this.closedByUser || this.connected) return;
    await this.open().catch(() => undefined);
  }

  /** Diagnostics builds only: drops the connection the way the OS does (not a user close). */
  simulateDrop() {
    this.ws?.close();
  }

  close() {
    this.closedByUser = true;
    this.ws?.close();
    this.ws = null;
  }
}
