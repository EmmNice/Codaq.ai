"use client";

import type { BuildChecks, SecurityReport } from "./api";
import { idToken } from "./auth";
import { getConfig } from "./config";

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
      security?: SecurityReport;
      checks?: BuildChecks;
      intent?: string;
    }
  | { type: "error"; generationId?: string; code: string; message: string; balanceMicro?: number }
  | { type: "notice"; generationId: string; message: string; requestId?: string }
  | { type: "byok_problem"; generationId: string; provider: string; code: string; message: string }
  | { type: "steer_ack"; generationId: string; ids: string[] }
  | { type: "permission_request"; generationId: string; requestId: string; kind: string; title: string; detail: string; expiresAt: string }
  | { type: "permission_resolved"; generationId: string; requestId: string; decision: "approved" | "denied" | "timeout"; auto?: boolean }
  | { type: "question"; generationId: string; requestId: string; question: string; options: string[]; expiresAt: string }
  | { type: "question_resolved"; generationId: string; requestId: string; answered: boolean }
  | { type: "secret_request"; generationId: string; requestId: string; name: string; description: string; link?: string; expiresAt: string }
  | { type: "secret_resolved"; generationId: string; requestId: string; name: string; saved: boolean };

/** Single shared, auto-reconnecting WebSocket to the Codaq generation API. */
export class CodaqSocket {
  private ws: WebSocket | null = null;
  private listeners = new Set<(m: ServerMessage) => void>();
  private opening: Promise<WebSocket> | null = null;
  private closedByUser = false;

  onMessage(fn: (m: ServerMessage) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private async open(): Promise<WebSocket> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return this.ws;
    if (this.opening) return this.opening;
    this.opening = (async () => {
      const [{ wsUrl }, token] = await Promise.all([getConfig(), idToken()]);
      if (!token) throw new Error("Please log in again.");
      return new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
        const t = setTimeout(() => reject(new Error("Could not connect to Codaq. Check your connection.")), 10_000);
        ws.onopen = () => {
          clearTimeout(t);
          this.ws = ws;
          resolve(ws);
        };
        ws.onerror = () => {
          clearTimeout(t);
          reject(new Error("Connection to Codaq failed."));
        };
        ws.onclose = () => {
          this.ws = null;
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
    this.ws?.close();
  }
}
