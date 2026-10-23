/**
 * End-to-end test against a DEPLOYED stage. Run:
 *   STACK=CodaqDev npx vitest --run --config e2e/vitest.config.ts
 *
 * Flow: sign-up (via FraudShield API) → confirm → $5 credit → login → project → real AI
 * generation over WebSocket → exact 2.5x deduction → depletion lock → admin actions →
 * prompt-rate fraud flag → suspension. Uses the SES mailbox simulator (no real email sent)
 * and cleans up after itself. Costs < $0.05 of Bedrock usage per run.
 */
import {
  AdminConfirmSignUpCommand,
  AdminDeleteUserCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { computeCharge, FREE_SIGNUP_CREDIT, getModel, usd } from "@codaq/core";
import { AuthenticationDetails, CognitoUser, CognitoUserPool } from "amazon-cognito-identity-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStaff, deleteStaff, staffSignIn } from "./staff.js";

const STACK = process.env.STACK ?? "CodaqDev";
// Unique per run; canonicalizes (strips +tag) to the SES simulator address.
const EMAIL = `success+e2e${Date.now().toString(36)}@simulator.amazonses.com`;
const CANONICAL = "success@simulator.amazonses.com";
const PASSWORD = `E2e-${Math.random().toString(36).slice(2)}Aa1`;

const cognito = new CognitoIdentityProviderClient({});
const runId = Date.now().toString(36);
const VIEWER_EMAIL = `viewer-${runId}@e2e.codaq.test`;
const SUPPORT_EMAIL = `support-${runId}@e2e.codaq.test`;
const ADMIN_EMAIL = `admin-${runId}@e2e.codaq.test`;
const STAFF_PASSWORD = `St4ff!${Math.random().toString(36).slice(2)}Xy`;
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
let out: Record<string, string>;
let sub = "";
let idToken = "";

async function outputs() {
  const cf = new CloudFormationClient({});
  const s = await cf.send(new DescribeStacksCommand({ StackName: STACK }));
  return Object.fromEntries((s.Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey!, o.OutputValue!]));
}

async function cleanup() {
  const users = await cognito.send(new ListUsersCommand({ UserPoolId: out.UserPoolId, Filter: `email ^= "success"` }));
  // Reset this machine's sign-up counters so repeated test runs aren't rate-limited.
  const ip = (await (await fetch("https://checkip.amazonaws.com")).text()).trim();
  const hour = Math.floor(Date.now() / 3_600_000);
  const day = Math.floor(Date.now() / 86_400_000);
  for (const Key of [
    { PK: `RATE#SIGNUP_IP#${ip}`, SK: String(hour) },
    { PK: `RATE#SIGNUP_BLOCKED#${ip}`, SK: String(day) },
    { PK: `CREDITLOCK#${CANONICAL}`, SK: "LOCK" },
    { PK: `PENDING#${CANONICAL}`, SK: "SIGNUP" },
  ]) {
    await ddb.send(new DeleteCommand({ TableName: out.TableName, Key }));
  }
  for (const u of users.Users ?? []) {
    const s = u.Attributes?.find((a) => a.Name === "sub")?.Value;
    await cognito.send(new AdminDeleteUserCommand({ UserPoolId: out.UserPoolId, Username: u.Username! }));
    if (!s) continue;
    const items = await ddb.send(
      new QueryCommand({ TableName: out.TableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `USER#${s}` } }),
    );
    for (const i of items.Items ?? []) await ddb.send(new DeleteCommand({ TableName: out.TableName, Key: { PK: i.PK, SK: i.SK } }));
  }
}

function login(): Promise<string> {
  const pool = new CognitoUserPool({ UserPoolId: out.UserPoolId!, ClientId: out.UserPoolClientId! });
  const user = new CognitoUser({ Username: EMAIL, Pool: pool });
  return new Promise((resolve, reject) =>
    user.authenticateUser(new AuthenticationDetails({ Username: EMAIL, Password: PASSWORD }), {
      onSuccess: (s) => resolve(s.getIdToken().getJwtToken()),
      onFailure: reject,
    }),
  );
}

async function api(method: string, path: string, body?: unknown, token = idToken) {
  const res = await fetch(`${out.HttpApiUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}

const setBalance = (micro: number) =>
  ddb.send(
    new UpdateCommand({
      TableName: out.TableName,
      Key: { PK: `USER#${sub}`, SK: "PROFILE" },
      UpdateExpression: "SET balanceMicro = :b",
      ExpressionAttributeValues: { ":b": micro },
    }),
  );
const profile = async () =>
  (await ddb.send(new GetCommand({ TableName: out.TableName, Key: { PK: `USER#${sub}`, SK: "PROFILE" }, ConsistentRead: true })))
    .Item as Record<string, any>;

/** Opens a socket, sends messages, collects server messages until `until` returns true. */
async function ws(messages: object[], until: (m: any, all: any[]) => boolean, timeoutMs = 240_000) {
  const sock = new WebSocket(`${out.WsUrl}?token=${idToken}`);
  const received: any[] = [];
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`ws timeout; got ${JSON.stringify(received.slice(-3))}`)), timeoutMs);
    sock.onopen = () => messages.forEach((m) => sock.send(JSON.stringify(m)));
    sock.onerror = () => reject(new Error("ws error"));
    sock.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      received.push(m);
      if (until(m, received)) {
        clearTimeout(t);
        resolve();
      }
    };
  });
  sock.close();
  return received;
}

beforeAll(async () => {
  out = await outputs();
  await cleanup();
  await createStaff(out.StaffPoolId!, VIEWER_EMAIL, STAFF_PASSWORD, "VIEWER");
  await createStaff(out.StaffPoolId!, SUPPORT_EMAIL, STAFF_PASSWORD, "SUPPORT");
  await createStaff(out.StaffPoolId!, ADMIN_EMAIL, STAFF_PASSWORD, "ADMIN");
}, 60_000);
afterAll(async () => {
  if (!out) return;
  await cleanup();
  for (const e of [VIEWER_EMAIL, SUPPORT_EMAIL, ADMIN_EMAIL]) await deleteStaff(out.StaffPoolId!, e);
}, 60_000);

/** Signs a staff member in, enrolling TOTP the first time and reusing the secret afterwards. */
const staffSecrets = new Map<string, string>();
const staffTokens = new Map<string, string>();
const lastTotpWindow = new Map<string, number>();
async function staffToken(email: string, opts: { fresh?: boolean } = {}): Promise<string> {
  if (!opts.fresh && staffTokens.has(email)) return staffTokens.get(email)!;
  // Cognito rejects a TOTP code that was already used, so wait for the next 30s window.
  const window = () => Math.floor(Date.now() / 30_000);
  while (lastTotpWindow.get(email) === window()) await new Promise((r) => setTimeout(r, 1000));
  const r = await staffSignIn(out.StaffPoolId!, out.StaffClientId!, email, STAFF_PASSWORD, staffSecrets.get(email));
  lastTotpWindow.set(email, window());
  staffSecrets.set(email, r.secret);
  staffTokens.set(email, r.idToken);
  return r.idToken;
}

async function adminApi(method: string, path: string, body: unknown, token?: string, idempotencyKey?: string): Promise<{ status: number; body: Record<string, any> }>;
async function adminApi(method: string, path: string, token: string): Promise<{ status: number; body: Record<string, any> }>;
async function adminApi(method: string, path: string, bodyOrToken: unknown, maybeToken?: string, idempotencyKey?: string) {
  const [body, token] = typeof bodyOrToken === "string" ? [undefined, bodyOrToken] : [bodyOrToken, maybeToken];
  const res = await fetch(`${out.AdminApiUrl}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}

describe(`Codaq E2E (${STACK})`, () => {
  let projectId = "";

  it("rejects disposable emails and direct Cognito sign-ups", async () => {
    const r = await api("POST", "/auth/signup", { email: "x@mailinator.com", password: PASSWORD }, "");
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("DISPOSABLE_EMAIL");
    const { SignUpCommand } = await import("@aws-sdk/client-cognito-identity-provider");
    await expect(
      cognito.send(new SignUpCommand({ ClientId: out.UserPoolClientId, Username: "bypass@codaq.com", Password: PASSWORD })),
    ).rejects.toThrow(/codaq\.com|PreSignUp/);
  });

  it("registers, confirms and grants the one-time $5 credit", async () => {
    const r = await api("POST", "/auth/signup", { email: EMAIL, password: PASSWORD, name: "E2E" }, "");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const users = await cognito.send(new ListUsersCommand({ UserPoolId: out.UserPoolId, Filter: `email = "${EMAIL}"` }));
    const username = users.Users![0]!.Username!;
    sub = users.Users![0]!.Attributes!.find((a) => a.Name === "sub")!.Value!;
    await cognito.send(new AdminConfirmSignUpCommand({ UserPoolId: out.UserPoolId, Username: username }));
    idToken = await login();
    const me = await api("GET", "/me");
    expect(me.status).toBe(200);
    expect(me.body.plan).toBe("FREE");
    expect(me.body.balanceMicro).toBe(FREE_SIGNUP_CREDIT);
    expect(me.body.models).toHaveLength(5);
  }, 60_000);

  it("blocks a second account with the same canonical email", async () => {
    const r = await api("POST", "/auth/signup", { email: "Success+other@simulator.amazonses.com", password: PASSWORD }, "");
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("EMAIL_EXISTS");
  });

  it("creates a project", async () => {
    const r = await api("POST", "/projects", { name: "E2E Counter" });
    expect(r.status).toBe(201);
    projectId = r.body.project.projectId;
  });

  it("generates code with a real model and deducts exactly RawCost × 2.5", async () => {
    const before = (await profile()).balanceMicro;
    const msgs = await ws(
      [{ action: "generate", projectId, model: "auto", prompt: "Build a tiny counter app with + and - buttons. Keep it under 40 lines total." }],
      (m) => m.type === "done" || m.type === "error",
    );
    const done = msgs.find((m) => m.type === "done");
    expect(done, JSON.stringify(msgs.filter((m) => m.type !== "delta"))).toBeTruthy();
    expect(msgs.some((m) => m.type === "delta")).toBe(true);
    expect(done.files.length).toBeGreaterThan(0);

    const gens = await api("GET", `/projects/${projectId}/generations`);
    const gen = (
      await ddb.send(
        new QueryCommand({
          TableName: out.TableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :g)",
          ExpressionAttributeValues: { ":pk": `PROJECT#${projectId}`, ":g": "GEN#" },
        }),
      )
    ).Items![0]!;
    // Charge = the generation model's tokens x 2.5, plus the Nova Micro routing call x 2.5.
    const expected = computeCharge({ inputTokens: gen.inputTokens, outputTokens: gen.outputTokens }, getModel(gen.model).pricing);
    const ledger = (
      await ddb.send(
        new QueryCommand({
          TableName: out.TableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :l)",
          FilterExpression: "kind = :u",
          ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":l": "LEDGER#", ":u": "USAGE" },
        }),
      )
    ).Items![0]!;
    const routerCharge = gen.chargedMicro - expected.userChargeMicro;
    expect(routerCharge).toBeGreaterThanOrEqual(0);
    expect(routerCharge).toBeLessThan(100); // routing costs < $0.0001
    expect(-ledger.amountMicro).toBe(gen.chargedMicro);
    // Raw AWS cost × 2.5 is what the user paid. The stored raw cost rounds the router and model
    // calls up to whole micro-dollars separately (≤ 2 µ$), so allow 2 × 2.5 = 5 µ$ of rounding.
    expect(Math.abs(gen.chargedMicro - ledger.rawCostMicro * 2.5)).toBeLessThanOrEqual(5);
    expect(expected.userChargeMicro).toBe(Math.ceil((expected.rawCostNano * 2.5) / 1000));

    const after = await profile();
    expect(after.balanceMicro).toBe(before - gen.chargedMicro);
    expect(after.reservedMicro).toBe(0);
    expect(after.activeGenerations).toBe(0);
    expect(gens.body.generations.length).toBe(1);

    const project = await api("GET", `/projects/${projectId}`);
    expect(Object.keys(project.body.files).length).toBeGreaterThan(0);
  }, 300_000);

  describe("intent routing (regression: greetings must not build apps)", () => {
    let chatProject = "";
    const send = (prompt: string) =>
      ws([{ action: "generate", projectId: chatProject, model: "auto", prompt }], (m) => m.type === "done" || m.type === "error");
    const filesOf = async () => Object.keys((await api("GET", `/projects/${chatProject}`)).body.files);

    beforeAll(async () => {
      chatProject = (await api("POST", "/projects", { name: "Intent tests" })).body.project.projectId;
    });

    it("answers a greeting conversationally without creating files", async () => {
      const msgs = await send("Hello");
      const done = msgs.find((m) => m.type === "done");
      expect(done, JSON.stringify(msgs.filter((m) => m.type !== "delta"))).toBeTruthy();
      expect(done.mode).toBe("chat");
      expect(done.files).toEqual([]);
      expect(done.message.length).toBeGreaterThan(0);
      expect(done.message).not.toMatch(/<file|<plan/);
      expect(await filesOf()).toEqual([]);
    }, 120_000);

    it("answers a general question directly without creating files", async () => {
      const done = (await send("What is the difference between REST and GraphQL?")).find((m) => m.type === "done");
      expect(done.mode).toBe("chat");
      expect(done.files).toEqual([]);
      expect(done.message).toMatch(/REST|GraphQL/);
      expect(await filesOf()).toEqual([]);
    }, 120_000);

    it("builds when asked to create an app", async () => {
      const done = (await send("Build a simple counter app with plus and minus buttons. Keep it to 3 small files.")).find((m) => m.type === "done");
      expect(done.mode).toBe("agent");
      expect(done.files.length).toBeGreaterThan(0);
      expect((await filesOf()).length).toBeGreaterThan(0);
    }, 300_000);

    it("modifies existing files for a change request", async () => {
      const before = (await api("GET", `/projects/${chatProject}`)).body.project.version;
      // Ask for something that cannot already be true (the build may have made the button green).
      const done = (await send("Change the plus button label to say Add one.")).find((m) => m.type === "done");
      expect(done.mode).toBe("agent");
      expect(done.files.length).toBeGreaterThan(0);
      expect((await api("GET", `/projects/${chatProject}`)).body.project.version).toBeGreaterThan(before);
    }, 300_000);

    it("answers a question about the project without changing it", async () => {
      const before = (await api("GET", `/projects/${chatProject}`)).body.project.version;
      const done = (await send("How does the counter keep track of the number?")).find((m) => m.type === "done");
      expect(done.mode).toBe("chat");
      expect(done.files).toEqual([]);
      expect((await api("GET", `/projects/${chatProject}`)).body.project.version).toBe(before);
    }, 120_000);
  });

  it("runs a Python backend in a container, serves it through the proxy, and bills per minute", async () => {
    const pid = (await api("POST", "/projects", { name: "Runner test" })).body.project.projectId;
    await api("PUT", `/projects/${pid}/files`, {
      files: {
        "main.py": 'from fastapi import FastAPI\napp = FastAPI()\n\n@app.get("/")\ndef root():\n    return {"hello": "from codaq"}\n',
        "requirements.txt": "fastapi==0.115.0\nuvicorn==0.30.6\n",
      },
    });
    const before = (await profile()).balanceMicro;
    const started = await api("POST", `/projects/${pid}/runs`);
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const runId = started.body.run.runId;

    let run = started.body.run;
    const logs: string[] = [];
    let token: string | undefined;
    for (let i = 0; i < 60 && run.status !== "RUNNING"; i++) {
      await new Promise((r) => setTimeout(r, 4000));
      const r = await api("GET", `/projects/${pid}/runs/${runId}${token ? `?logToken=${encodeURIComponent(token)}` : ""}`);
      run = r.body.run;
      token = r.body.logToken;
      logs.push(...r.body.logs);
      expect(["STARTING", "RUNNING"], logs.join("\n")).toContain(run.status);
    }
    expect(run.status).toBe("RUNNING");

    // Open link → cookie → app response (uvicorn may still be installing: retry for a while).
    const open = await fetch(run.previewUrl, { redirect: "manual" });
    expect(open.status).toBe(302);
    const cookie = open.headers.getSetCookie()[0]!.split(";")[0]!;
    const base = new URL(run.previewUrl).origin;
    let body = "";
    for (let i = 0; i < 40 && !body.includes("from codaq"); i++) {
      body = await (await fetch(`${base}/`, { headers: { cookie } })).text();
      if (!body.includes("from codaq")) await new Promise((r) => setTimeout(r, 4000));
    }
    expect(body, logs.join("\n")).toContain('"hello":"from codaq"');
    expect((await fetch(`${base}/`)).status).toBe(401); // no cookie → private

    const stopped = await api("POST", `/projects/${pid}/runs/${runId}/stop`);
    expect(stopped.body.run.status).toBe("STOPPED");
    const p = await profile();
    expect(p.balanceMicro).toBe(before - stopped.body.run.chargedMicro);
    expect(stopped.body.run.chargedMicro).toBe(620 * stopped.body.run.minutes); // 2.5 × $0.000248/min
    expect(p.reservedMicro).toBe(0);
  }, 420_000);

  it("blocks generation below $0.10 with an upgrade error", async () => {
    await setBalance(usd(0.05));
    const msgs = await ws([{ action: "generate", projectId, model: "claude-haiku-4-5", prompt: "Add a reset button" }], (m) => m.type === "error" || m.type === "done");
    expect(msgs.at(-1).code).toBe("INSUFFICIENT_BALANCE");
    expect((await profile()).balanceMicro).toBe(usd(0.05));
  }, 120_000);

  it("never lets a balance go negative when it runs out mid-generation", async () => {
    await setBalance(usd(0.11));
    const msgs = await ws(
      [{ action: "generate", projectId, model: "nova-pro", prompt: "Rewrite the app as a full analytics dashboard with 6 charts, a sidebar, settings page and a data table. Make every file very detailed." }],
      (m) => m.type === "error" || m.type === "done",
    );
    const last = msgs.at(-1);
    const p = await profile();
    expect(p.balanceMicro).toBeGreaterThanOrEqual(0);
    expect(p.reservedMicro).toBe(0);
    if (last.type === "done") expect(["limit", "balance", undefined]).toContain(last.stopped);
  }, 300_000);

  it("customer tokens cannot reach the Admin API", async () => {
    const r = await fetch(`${out.AdminApiUrl}/v1/stats`, { headers: { authorization: `Bearer ${idToken}` } });
    expect(r.status).toBe(401);
  });

  it("staff console: role-based access, stats, search, credits, plan, audit", async () => {
    const viewer = { idToken: await staffToken(VIEWER_EMAIL) };
    const admin = { idToken: await staffToken(ADMIN_EMAIL) };
    // Second sign-in requires the authenticator code (MFA is mandatory for staff).
    expect(await staffToken(ADMIN_EMAIL, { fresh: true })).toBeTruthy();

    expect((await adminApi("GET", "/v1/me", admin.idToken)).body.staff.role).toBe("ADMIN");
    const stats = await adminApi("GET", "/v1/stats", viewer.idToken);
    expect(stats.status).toBe(200);
    expect(stats.body.chargedMicro).toBeGreaterThan(stats.body.rawCostMicro);
    expect(stats.body.grossMarginPct).toBeGreaterThan(55);
    expect((await adminApi("GET", "/v1/health", viewer.idToken)).body.spendCaps.generationPaused).toBe(false);

    const search = await adminApi("GET", `/v1/users?q=${encodeURIComponent(EMAIL)}`, viewer.idToken);
    expect(search.body.users[0].sub).toBe(sub);

    // VIEWER is read-only; reason is mandatory.
    const denied = await adminApi("POST", `/v1/users/${sub}/actions`, { action: "ADJUST_CREDITS", amountUsd: 1, reason: "e2e" }, viewer.idToken);
    expect(denied.status).toBe(403);
    const noReason = await adminApi("POST", `/v1/users/${sub}/actions`, { action: "ADJUST_CREDITS", amountUsd: 1 }, admin.idToken);
    expect(noReason.status).toBe(400);

    const before = (await profile()).balanceMicro;
    const key = `e2e-${Date.now()}`;
    const adj = await adminApi("POST", `/v1/users/${sub}/actions`, { action: "ADJUST_CREDITS", amountUsd: 2.5, reason: "e2e top-up" }, admin.idToken, key);
    expect(adj.status).toBe(200);
    // Same idempotency key again: applied once.
    await adminApi("POST", `/v1/users/${sub}/actions`, { action: "ADJUST_CREDITS", amountUsd: 2.5, reason: "e2e top-up" }, admin.idToken, key);
    expect((await profile()).balanceMicro).toBe(before + usd(2.5));

    const plan = await adminApi("POST", `/v1/users/${sub}/actions`, { action: "SET_PLAN", plan: "PRO", reason: "e2e" }, admin.idToken);
    expect(plan.body.user.plan).toBe("PRO");

    const audit = await adminApi("GET", "/v1/audit", admin.idToken);
    expect(audit.body.entries.some((e: any) => e.action === "STAFF_ADJUST_CREDITS" && e.target === sub)).toBe(true);
    expect((await adminApi("GET", "/v1/audit", viewer.idToken)).status).toBe(403);
  }, 120_000);

  it("FraudShield flags >10 prompts/minute, pauses the account, and staff can resolve it", async () => {
    await setBalance(0); // workers exit before any model call — this test costs nothing
    const burst = Array.from({ length: 12 }, () => ({ action: "generate", projectId, model: "claude-haiku-4-5", prompt: "hi" }));
    const msgs = await ws(burst, (m) => m.code === "ACCOUNT_FLAGGED", 60_000);
    expect(msgs.some((m) => m.code === "ACCOUNT_FLAGGED")).toBe(true);
    expect((await profile()).status).toBe("FLAGGED_FOR_FRAUD");

    const supportToken = await staffToken(SUPPORT_EMAIL);
    const alerts = await adminApi("GET", "/v1/fraud", supportToken);
    const alert = alerts.body.alerts.find((a: any) => a.sub === sub && a.kind === "PROMPT_RATE");
    expect(alert).toBeTruthy();
    const resolved = await adminApi("POST", `/v1/fraud/${encodeURIComponent(alert.id)}/resolve`, { reason: "e2e reviewed" }, supportToken);
    expect(resolved.status).toBe(200);
  }, 120_000);

  it("staff can suspend a user, which signs them out of Cognito", async () => {
    const supportToken = await staffToken(SUPPORT_EMAIL);
    const r = await adminApi("POST", `/v1/users/${sub}/actions`, { action: "SET_STATUS", status: "SUSPENDED", reason: "e2e suspension" }, supportToken);
    expect(r.status).toBe(200);
    expect(r.body.user.status).toBe("SUSPENDED");
    await expect(login()).rejects.toThrow(/disabled/i);
    const ban = await adminApi("POST", `/v1/users/${sub}/actions`, { action: "SET_STATUS", status: "BANNED", reason: "support cannot ban" }, supportToken);
    expect(ban.status).toBe(403);
  }, 60_000);
});
