"use client";

import { idToken } from "./auth";
import { getConfig } from "./config";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const { httpApiUrl } = await getConfig();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.auth !== false) {
    const token = await idToken();
    if (!token) throw new ApiError(401, "UNAUTHORIZED", "Please log in.");
    headers.authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${httpApiUrl}${path}`, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? "ERROR", data.message ?? `Request failed (${res.status})`);
  return data as T;
}

export interface Me {
  sub: string;
  email: string;
  name?: string;
  plan: "FREE" | "PRO" | "SCALE" | "TEAM";
  status: string;
  balanceMicro: number;
  periodCreditsMicro: number;
  currentPeriodEnd?: string;
  promptCount: number;
  models: { id: string; label: string; provider: string; description: string; tier: string }[];
}

export interface Project {
  projectId: string;
  name: string;
  description?: string;
  version: number;
  fileCount: number;
  createdAt: string;
  updatedAt: string;
  lastModel?: string;
  publishedUrl?: string;
}

export interface Generation {
  generationId: string;
  prompt: string;
  message: string;
  files: string[];
  /** Files this generation created (the rest of `files` were edited). */
  created?: string[];
  plan?: string[];
  mode?: "chat" | "agent";
  model: string;
  chargedMicro: number;
  stopped?: string;
  /** Project version produced by this generation (restorable checkpoint). */
  version?: number;
  security?: SecurityReport;
  /** Platform-verified checks run after the reply (not claims made by the model). */
  checks?: BuildChecks;
  intent?: string;
  createdAt: string;
}

export interface BuildChecks {
  build: { status: "passed" | "failed" | "not-applicable"; errors: string[]; warnings: number };
  skippedPaths?: string[];
}

export interface SecurityFinding {
  rule: string;
  severity: "HIGH" | "MEDIUM" | "LOW";
  file: string;
  line: number;
  message: string;
}

export interface SecurityReport {
  findings: SecurityFinding[];
  summary: { high: number; medium: number; low: number };
}
