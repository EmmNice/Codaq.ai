"use client";

import type { BuildChecks, PhaseInfo, SecurityReport } from "./api";
import type { TimelineItem, TimelineStep } from "@codaq/core";
import { idToken } from "./auth";
import { getConfig } from "./config";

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
      intent?: string;
      /** Phased build: the plan, or this phase's result and the project's progress. */
      phase?: PhaseInfo;
    }
  | { type: "error"; generationId?: string; code: string; message: string; balanceMicro?: number; /** safeDrafts: the work so far was kept as this draft. */ draftId?: string }
  /** livePreview: the task's latest checkpoint builds; fetch it with GET /projects/{id}/drafts/{draftId}. */
  | { type: "preview_ready"; generationId: string; draftId: string; seq: number }
  | { type: "notice"; generationId: string; message: string; requestId?: string }
  | { type: "byok_problem"; generationId: string; provider: string; code: string; message: string }
  | { type: "steer_ack"; generationId: string; ids: string[] }
  | { type: "permission_request"; generationId: string; requestId: string; kind: string; title: string; detail: string; expiresAt: string }
  | { type: "permission_resolved"; generationId: string; requestId: string; decision: "approved" | "denied" | "timeout"; auto?: boolean }
  | { type: "question"; generationId: string; requestId: string; question: string; options: string[]; expiresAt: string }
  | { type: "question_resolved"; generationId: string; requestId: string; answered: boolean }
  | { type: "secret_request"; generationId: string; requestId: string; name: string; description: string; link?: string; expiresAt: string }
  | { type: "secret_resolved"; generationId: string; requestId: string; name: string; saved: boolean }
  /** Ask first: business details for the site, with a countdown before placeholders are used. */
  | { type: "details_request"; generationId: string; requestId: string; fields: { key: string; label: string; hint: string; value: string }[]; seconds: number; expiresAt: string }
  | { type: "details_resolved"; generationId: string; requestId: string; outcome: "provided" | "skipped" | "timeout" }
  /** The task running on the project, so far (answer to subscribe, also after a reconnect). */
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
      pending: ({ type: "permission_request" | "question" | "secret_request" | "details_request" } & Record<string, unknown>)[];
    }
  /** Nothing is running on the project (answer to subscribe). */
  | { type: "idle"; projectId: string };

/**
 * The editor's WebSocket to Codaq. It reconnects on its own (dropped connection, phone screen
 * locked, network change) and re-subscribes to the open project each time, so a task that is
 * still running is picked up again with everything it did in the meantime.
 */
export class CodaqSocket {
  private ws: WebSocket | null = null;
  private listeners = new Set<(m: ServerMessage) => void>();
  private opening: Promise<WebSocket> | null = null;
  private closedByUser = false;
  private projectId: string | null = null;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private wake = () => {
    if (document.visibilityState === "visible") void this.ensure();
  };

  constructor() {
    if (typeof window !== "undefined") {
      document.addEventListener("visibilitychange", this.wake);
      window.addEventListener("online", this.wake);
      window.addEventListener("pageshow", this.wake);
    }
  }

  onMessage(fn: (m: ServerMessage) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Follow this project: on every (re)connect the server sends `resume` or `idle`. */
  watch(projectId: string) {
    this.projectId = projectId;
    void this.ensure();
  }

  get connected() {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  /** Opens the socket if it isn't (and re-subscribes). Safe to call any time. */
  async ensure(): Promise<void> {
    if (this.closedByUser) return;
    try {
      await this.open();
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    if (this.closedByUser || this.retryTimer) return;
    const delay = Math.min(15_000, 800 * 2 ** this.retry++);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.ensure();
    }, delay);
  }

  private async open(): Promise<WebSocket> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return this.ws;
    if (this.opening) return this.opening;
    this.opening = (async () => {
      const [{ wsUrl }, token] = await Promise.all([getConfig(), idToken()]);
      if (!token) throw new Error("Please log in again.");
      return new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
        const t = setTimeout(() => {
          reject(new Error("Could not connect to Codaq. Check your connection."));
          ws.close();
        }, 10_000);
        ws.onopen = () => {
          clearTimeout(t);
          this.ws = ws;
          this.retry = 0;
          // Ask what's running on the project: a task started earlier (another tab, before the
          // phone slept, before this page was opened) continues here.
          if (this.projectId) ws.send(JSON.stringify({ action: "subscribe", projectId: this.projectId }));
          resolve(ws);
        };
        ws.onerror = () => {
          clearTimeout(t);
          reject(new Error("Connection to Codaq failed."));
        };
        ws.onclose = () => {
          if (this.ws === ws) this.ws = null;
          if (!this.closedByUser && this.projectId) this.scheduleReconnect();
        };
        ws.onmessage = (e) => {
          try {
            const msg = JSON.parse(String(e.data)) as ServerMessage;
            this.listeners.forEach((l) => l(msg));
          } catch {
            /* ignore malformed */
          }
        };
      });
    })().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  async send(msg: object) {
    this.closedByUser = false;
    const ws = await this.open();
    ws.send(JSON.stringify(msg));
  }

  close() {
    this.closedByUser = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (typeof window !== "undefined") {
      document.removeEventListener("visibilitychange", this.wake);
      window.removeEventListener("online", this.wake);
      window.removeEventListener("pageshow", this.wake);
    }
    this.ws?.close();
  }
}
