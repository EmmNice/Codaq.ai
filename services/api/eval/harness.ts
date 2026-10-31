/**
 * Thin client for the deployed Codaq API, used by the agent evaluation suite.
 * Creates one throwaway customer (SES mailbox simulator, so no real email is sent),
 * talks to the HTTP and WebSocket APIs exactly like the editor does, and cleans up.
 */
import {
  AdminConfirmSignUpCommand,
  AdminDeleteUserCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { AuthenticationDetails, CognitoUser, CognitoUserPool } from "amazon-cognito-identity-js";
import { TestLock } from "./test-lock.js";
import { solvePow } from "@codaq/core";
/** Cloudflare's documented dummy token: accepted only by Turnstile TEST secrets (test stages). */
const TURNSTILE_TEST_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
import { deleteOwnerDatabases } from "../src/lib/app-db.js";

export type FileMap = Record<string, string>;
export interface HarnessSnapshot {
  email: string;
  password: string;
  sub: string;
  lockOwner: string;
}

const cognito = new CognitoIdentityProviderClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const CANONICAL = "success@simulator.amazonses.com";

/** FraudShield pauses accounts that send more than 10 prompts a minute; stay well under it. */
const MIN_GAP_MS = 7_000;

export class Harness {
  out: Record<string, string> = {};
  sub = "";
  private token = "";
  private email = `success+eval${Date.now().toString(36)}@simulator.amazonses.com`;
  private password = `Ev4l-${Math.random().toString(36).slice(2)}Aa1`;
  private lastPrompt = 0;
  private lock: TestLock | null = null;

  constructor(private stack: string) {}

  private async loadOutputs() {
    const cf = new CloudFormationClient({});
    const s = await cf.send(new DescribeStacksCommand({ StackName: this.stack }));
    this.out = Object.fromEntries((s.Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey!, o.OutputValue!]));
  }

  /** What another process needs to carry on with the same test account (regression runner hand-off). */
  snapshot(): HarnessSnapshot {
    return { email: this.email, password: this.password, sub: this.sub, lockOwner: this.lock?.owner ?? "" };
  }

  /** Picks up a run another invocation started: same account, same lock; signs in again. */
  async resume(snap: HarnessSnapshot) {
    await this.loadOutputs();
    this.email = snap.email;
    this.password = snap.password;
    this.sub = snap.sub;
    this.lock = new TestLock(this.out.TableName!, `eval:${this.stack}`, snap.lockOwner);
    await this.lock.acquire(0);
    this.token = await this.login();
  }

  async setup(balanceMicro: number, opts: { lockWaitMs?: number } = {}) {
    await this.loadOutputs();
    // Never clean up while another live suite is using the shared simulator account.
    this.lock = new TestLock(this.out.TableName!, `eval:${this.stack}`);
    await this.lock.acquire(opts.lockWaitMs);
    await this.removeStaleTestAccounts();
    await this.resetSignupCounters();
    const r = await this.api("POST", "/auth/signup", { email: this.email, password: this.password, name: "Eval" }, "");
    if (r.status !== 200) throw new Error(`signup failed: ${JSON.stringify(r.body)}`);
    const users = await cognito.send(new ListUsersCommand({ UserPoolId: this.out.UserPoolId, Filter: `email = "${this.email}"` }));
    const u = users.Users![0]!;
    this.sub = u.Attributes!.find((a) => a.Name === "sub")!.Value!;
    await cognito.send(new AdminConfirmSignUpCommand({ UserPoolId: this.out.UserPoolId, Username: u.Username! }));
    this.token = await this.login();
    // A paid plan so the suite isn't limited to the free project count; credit is test money.
    await ddb.send(
      new UpdateCommand({
        TableName: this.out.TableName,
        Key: { PK: `USER#${this.sub}`, SK: "PROFILE" },
        UpdateExpression: "SET balanceMicro = :b, #p = :plan", ConditionExpression: "attribute_exists(PK)",
        ExpressionAttributeNames: { "#p": "plan" },
        ExpressionAttributeValues: { ":b": balanceMicro, ":plan": "PRO" },
      }),
    );
  }

  /** Saves an eval run summary where the staff console (AI operations) can read it. */
  async recordEvalRun(stage: string, summary: Record<string, unknown>) {
    const iso = new Date().toISOString();
    await ddb.send(
      new PutCommand({
        TableName: this.out.TableName,
        Item: { PK: `EVAL#${stage}`, SK: iso, type: "EVAL", createdAt: iso, ttl: Math.floor(Date.now() / 1000) + 365 * 86400, ...summary },
      }),
    );
  }

  async teardown() {
    try {
      await this.cleanupOwnAccount();
    } finally {
      await this.lock?.release();
    }
  }

  private async cleanupOwnAccount() {
    if (!this.out.UserPoolId) return;
    const users = await cognito.send(new ListUsersCommand({ UserPoolId: this.out.UserPoolId, Filter: `email = "${this.email}"` }));
    for (const u of users.Users ?? []) await cognito.send(new AdminDeleteUserCommand({ UserPoolId: this.out.UserPoolId, Username: u.Username! }));
    if (this.sub) {
      // Managed databases the test builds created (capability "appDatabases") must not outlive the run.
      const dbs = await deleteOwnerDatabases(this.sub, this.out.TableName).catch((e) => (console.warn("app database cleanup failed", e), []));
      if (dbs.length) console.log(`deleted ${dbs.length} test database(s)`);
      const items = await ddb.send(
        new QueryCommand({ TableName: this.out.TableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `USER#${this.sub}` } }),
      );
      for (const i of items.Items ?? []) await ddb.send(new DeleteCommand({ TableName: this.out.TableName, Key: { PK: i.PK, SK: i.SK } }));
    }
    await this.resetSignupCounters();
  }

  /**
   * Removes test accounts left behind by an interrupted run. Only SES-simulator addresses
   * (success+…@simulator.amazonses.com) are touched — never real customers.
   */
  private async removeStaleTestAccounts() {
    const users = await cognito.send(new ListUsersCommand({ UserPoolId: this.out.UserPoolId, Filter: `email ^= "success+"` }));
    for (const u of users.Users ?? []) {
      if (!/@simulator\.amazonses\.com$/.test(u.Attributes?.find((a) => a.Name === "email")?.Value ?? "")) continue;
      await cognito.send(new AdminDeleteUserCommand({ UserPoolId: this.out.UserPoolId, Username: u.Username! }));
    }
    const profiles = await ddb.send(
      new QueryCommand({
        TableName: this.out.TableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :e",
        ExpressionAttributeValues: { ":e": `EMAIL#${CANONICAL}` },
      }),
    );
    for (const p of profiles.Items ?? []) {
      const items = await ddb.send(
        new QueryCommand({ TableName: this.out.TableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": p.PK } }),
      );
      for (const i of items.Items ?? []) await ddb.send(new DeleteCommand({ TableName: this.out.TableName, Key: { PK: i.PK, SK: i.SK } }));
    }
  }

  private async resetSignupCounters() {
    const ip = (await (await fetch("https://checkip.amazonaws.com")).text()).trim();
    const hour = Math.floor(Date.now() / 3_600_000);
    const day = Math.floor(Date.now() / 86_400_000);
    for (const Key of [
      { PK: `RATE#SIGNUP_IP#${ip}`, SK: String(hour) },
      { PK: `RATE#SIGNUP_BLOCKED#${ip}`, SK: String(day) },
      { PK: `CREDITLOCK#${CANONICAL}`, SK: "LOCK" },
      { PK: `PENDING#${CANONICAL}`, SK: "SIGNUP" },
    ]) {
      await ddb.send(new DeleteCommand({ TableName: this.out.TableName, Key }));
    }
  }

  private login(): Promise<string> {
    const pool = new CognitoUserPool({ UserPoolId: this.out.UserPoolId!, ClientId: this.out.UserPoolClientId! });
    const user = new CognitoUser({ Username: this.email, Pool: pool });
    return new Promise((resolve, reject) =>
      user.authenticateUser(new AuthenticationDetails({ Username: this.email, Password: this.password }), {
        onSuccess: (s) => resolve(s.getIdToken().getJwtToken()),
        onFailure: reject,
      }),
    );
  }

  async api(method: string, path: string, body?: unknown, token = this.token): Promise<{ status: number; body: Record<string, any> }> {
    const res = await fetch(`${this.out.HttpApiUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const out = { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
    // Long runs outlive the one-hour ID token: sign in again and retry once.
    if (out.status === 401 && token && token === this.token && this.email) {
      this.token = await this.login();
      return this.api(method, path, body, this.token);
    }
    // Brief API errors (throttling, a cold start timing out) shouldn't end a two-hour run.
    if ((out.status === 429 || out.status >= 500) && method === "GET" && !(this as { retried?: boolean }).retried) {
      (this as { retried?: boolean }).retried = true;
      await new Promise((r) => setTimeout(r, 3_000));
      try {
        return await this.api(method, path, body, token);
      } finally {
        (this as { retried?: boolean }).retried = false;
      }
    }
    // Sign-up proof-of-work check: solve it like the web and mobile apps do, then send again.
    const CAPTCHA_ASKED = Boolean(out.body.details?.captcha);
    const challenge = out.status === 428 && out.body.error === "CHALLENGE_REQUIRED" ? out.body.details?.challenge : null;
    if (challenge && body && typeof body === "object" && !("challenge" in body)) {
      const nonce = await solvePow(challenge.token);
      if (nonce) return this.api(method, path, { ...(body as object), challenge: { token: challenge.token, nonce }, ...(CAPTCHA_ASKED ? { captchaToken: TURNSTILE_TEST_TOKEN } : {}) }, token);
    }
    return out;
  }

  async createProject(name: string, files?: FileMap): Promise<string> {
    const r = await this.api("POST", "/projects", { name });
    if (r.status !== 201) throw new Error(`create project failed: ${JSON.stringify(r.body)}`);
    const id = r.body.project.projectId as string;
    if (files) await this.api("PUT", `/projects/${id}/files`, { files });
    return id;
  }

  async project(id: string): Promise<{ version: number; files: FileMap }> {
    const r = await this.api("GET", `/projects/${id}`);
    if (r.status !== 200) throw new Error(`GET /projects/${id} failed: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    return { version: r.body.project.version, files: r.body.files ?? {} };
  }

  async generations(id: string): Promise<any[]> {
    return (await this.api("GET", `/projects/${id}/generations`)).body.generations ?? [];
  }

  /** Sends one message the way the editor does and waits for the final result. */
  async generate(projectId: string, prompt: string, opts: { model?: string; fixError?: string; securityFix?: boolean; timeoutMs?: number; stopAfterMs?: number; extra?: Record<string, unknown> } = {}) {
    // Slowed down by the prompt-rate limit: wait it out like a person would, then send again.
    for (let attempt = 0; ; attempt++) {
      const r = await this.generateOnce(projectId, prompt, opts);
      if (r.error?.code !== "RATE_LIMITED" || attempt >= 4) return r;
      await new Promise((res) => setTimeout(res, 75_000));
    }
  }

  private async generateOnce(projectId: string, prompt: string, opts: { model?: string; fixError?: string; securityFix?: boolean; timeoutMs?: number; stopAfterMs?: number; extra?: Record<string, unknown> }) {
    const wait = this.lastPrompt + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastPrompt = Date.now();
    const started = Date.now();
    const msgs = await this.ws(
      [{ action: "generate", projectId, model: opts.model ?? "auto", prompt, ...(opts.fixError ? { fixError: opts.fixError } : {}), ...(opts.securityFix ? { securityFix: true } : {}), ...(opts.extra ?? {}) }],
      (m) => m.type === "done" || m.type === "error",
      opts.timeoutMs ?? 300_000,
      opts.stopAfterMs,
    );
    const done = msgs.find((m) => m.type === "done");
    const error = msgs.find((m) => m.type === "error");
    const status = msgs.find((m) => m.type === "status" && m.stage === "generating");
    return { done, error, model: status?.model as string | undefined, latencyMs: Date.now() - started };
  }

  /** A second editor (another tab, or the same one after a refresh) on the same account. */
  openSocket(): WebSocket {
    return new WebSocket(`${this.out.WsUrl}?token=${this.token}`);
  }

  /**
   * A two-way session, like a user watching the editor: starts a task, calls `onMessage` for every
   * server message with a `reply` function for steering / permission answers, and resolves on done/error.
   */
  async converse(
    projectId: string,
    prompt: string,
    onMessage: (m: any, reply: (msg: object) => void) => void,
    opts: { model?: string; autonomy?: "ask" | "auto"; timeoutMs?: number; extra?: Record<string, unknown> } = {},
  ): Promise<any[]> {
    const wait = this.lastPrompt + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastPrompt = Date.now();
    const sock = new WebSocket(`${this.out.WsUrl}?token=${this.token}`);
    const received: any[] = [];
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`ws timeout; got ${JSON.stringify(received.slice(-2))}`)), opts.timeoutMs ?? 600_000);
      sock.onopen = () => sock.send(JSON.stringify({ action: "generate", projectId, model: opts.model ?? "auto", prompt, autonomy: opts.autonomy ?? "ask", ...(opts.extra ?? {}) }));
      sock.onerror = () => reject(new Error("ws error"));
      // A socket API Gateway closed (idle, or dropped) never gets "done": say so at once instead of
      // waiting for the timeout, with what arrived last.
      sock.onclose = (e) => {
        clearTimeout(t);
        reject(new Error(`ws closed before the task ended (code ${e.code}); last: ${JSON.stringify(received.slice(-2)).slice(0, 400)}`));
      };
      sock.onmessage = (e) => {
        const m = JSON.parse(String(e.data));
        if (m.type !== "delta") received.push(m);
        onMessage(m, (msg) => sock.readyState === WebSocket.OPEN && sock.send(JSON.stringify(msg)));
        if (m.type === "done" || m.type === "error") {
          clearTimeout(t);
          resolve();
        }
      };
    });
    sock.close();
    return received;
  }

  private async ws(messages: object[], until: (m: any) => boolean, timeoutMs: number, stopAfterMs?: number) {
    const sock = new WebSocket(`${this.out.WsUrl}?token=${this.token}`);
    const received: any[] = [];
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`ws timeout; got ${JSON.stringify(received.slice(-2))}`)), timeoutMs);
      sock.onopen = () => messages.forEach((m) => sock.send(JSON.stringify(m)));
      sock.onerror = () => reject(new Error("ws error"));
      sock.onmessage = (e) => {
        const m = JSON.parse(String(e.data));
        // Evals measure the build, not the permission flow (eval/interaction.ts covers that):
        // answer prompts the way a user clicking "Allow" would. They're kept in `received`.
        if (m.type === "permission_request") sock.send(JSON.stringify({ action: "permission", generationId: m.generationId, requestId: m.requestId, decision: "approved" }));
        // Like the editor's Stop button: stop the task stopAfterMs after it starts.
        if (stopAfterMs !== undefined && m.generationId && !received.some((r) => r.generationId)) {
          setTimeout(() => sock.readyState === WebSocket.OPEN && sock.send(JSON.stringify({ action: "stop", generationId: m.generationId })), stopAfterMs);
        }
        if (m.type !== "delta") received.push(m);
        if (until(m)) {
          clearTimeout(t);
          resolve();
        }
      };
    });
    sock.close();
    return received;
  }

  /** Starts the project's backend in the Console runner and returns the response body of `path`. */
  /** A project's decrypted environment variables (test-only; reads the table directly). */
  async projectEnv(projectId: string): Promise<Record<string, string>> {
    const { GetCommand } = await import("@aws-sdk/lib-dynamodb");
    const item = (await ddb.send(new GetCommand({ TableName: this.out.TableName, Key: { PK: `PROJECT#${projectId}`, SK: "ENV" } }))).Item;
    if (!item?.data) return {};
    const { decryptSecret } = await import("../src/lib/crypto.js");
    return JSON.parse(await decryptSecret(String(item.data), { sub: this.sub, projectId })) as Record<string, string>;
  }

  async runBackend(
    projectId: string,
    path: string,
    opts: { method?: "GET" | "POST"; body?: unknown; thenGet?: string } = {},
  ): Promise<{ ok: boolean; body: string; logs: string[]; error?: string }> {
    const started = await this.api("POST", `/projects/${projectId}/runs`);
    if (started.status !== 201) return { ok: false, body: "", logs: [], error: JSON.stringify(started.body) };
    const runId = started.body.run.runId as string;
    let run = started.body.run;
    let token: string | undefined;
    const logs: string[] = [];
    try {
      for (let i = 0; i < 60 && run.status === "STARTING"; i++) {
        await new Promise((r) => setTimeout(r, 4000));
        const r = await this.api("GET", `/projects/${projectId}/runs/${runId}${token ? `?logToken=${encodeURIComponent(token)}` : ""}`);
        run = r.body.run;
        token = r.body.logToken;
        logs.push(...(r.body.logs ?? []));
      }
      if (run.status !== "RUNNING") return { ok: false, body: "", logs, error: `run status ${run.status}` };
      const open = await fetch(run.previewUrl, { redirect: "manual" });
      const cookie = open.headers.getSetCookie()[0]?.split(";")[0] ?? "";
      const base = new URL(run.previewUrl).origin;
      let body = "";
      let ok = false;
      // Dependencies may still be installing: retry for up to ~3 minutes.
      for (let i = 0; i < 45 && !ok; i++) {
        const res = await fetch(`${base}${path}`, {
          method: opts.method ?? "GET",
          headers: { cookie, ...(opts.body ? { "content-type": "application/json" } : {}) },
          body: opts.body ? JSON.stringify(opts.body) : undefined,
        }).catch(() => null);
        body = res ? await res.text() : "";
        ok = Boolean(res && res.status >= 200 && res.status < 300);
        if (ok && opts.thenGet) {
          const g = await fetch(`${base}${opts.thenGet}`, { headers: { cookie } }).catch(() => null);
          body = g ? await g.text() : "";
          ok = Boolean(g && g.status === 200);
        }
        if (!ok) {
          await new Promise((r) => setTimeout(r, 4000));
          const r = await this.api("GET", `/projects/${projectId}/runs/${runId}${token ? `?logToken=${encodeURIComponent(token)}` : ""}`);
          token = r.body.logToken;
          logs.push(...(r.body.logs ?? []));
          if (r.body.run?.status && !["RUNNING", "STARTING"].includes(r.body.run.status)) break;
        }
      }
      return { ok, body: body.slice(0, 2000), logs };
    } finally {
      await this.api("POST", `/projects/${projectId}/runs/${runId}/stop`);
    }
  }
}
