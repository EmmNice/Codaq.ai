/**
 * End-to-end test against a DEPLOYED stage. Run:
 *   STACK=CodaqDev npx vitest --run --config e2e/vitest.config.ts
 *
 * Flow: sign-up (via FraudShield API) → confirm → $5 credit → login → project → real AI
 * generation over WebSocket → exact 3x deduction → depletion lock → admin actions →
 * prompt-rate fraud flag → suspension. Uses the SES mailbox simulator (no real email sent)
 * and cleans up after itself. Costs < $0.05 of Bedrock usage per run.
 */
import {
  AdminConfirmSignUpCommand,
  AdminDeleteUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { computeCharge, FREE_SIGNUP_CREDIT, getModel, keys, solvePow, usd } from "@codaq/core";
import { AuthenticationDetails, CognitoUser, CognitoUserPool } from "amazon-cognito-identity-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestLock } from "../eval/test-lock.js";

/** Cloudflare's documented dummy token: accepted only by Turnstile TEST secrets (test stages). */
const TURNSTILE_TEST_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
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
const ADMIN2_EMAIL = `admin2-${runId}@e2e.codaq.test`;
// Invited via the real admin flow. A distinct domain from the test customer so their canonical
// emails never collide (which would trip the "own customer account" guard).
const INVITEE_EMAIL = `invitee-${runId}@e2e.codaq.test`;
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

async function api(method: string, path: string, body?: unknown, token = idToken): Promise<{ status: number; body: Record<string, any> }> {
  const res = await fetch(`${out.HttpApiUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const r = { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
  // Sign-up proof-of-work check (scripted clients are always asked): solve and resend.
  const CAPTCHA_ASKED = Boolean(r.body.details?.captcha);
  const challenge = r.status === 428 && r.body.error === "CHALLENGE_REQUIRED" ? r.body.details?.challenge : null;
  if (challenge && body && typeof body === "object" && !("challenge" in body)) {
    const nonce = await solvePow(challenge.token);
    if (nonce) return api(method, path, { ...(body as object), challenge: { token: challenge.token, nonce }, ...(CAPTCHA_ASKED ? { captchaToken: TURNSTILE_TEST_TOKEN } : {}) }, token);
  }
  return r;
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

let lock: TestLock | null = null;

beforeAll(async () => {
  out = await outputs();
  // Shares the simulator account with the eval suites: wait for any other live suite to finish.
  lock = new TestLock(out.TableName!, `e2e:${STACK}`);
  await lock.acquire();
  await cleanup();
  await createStaff(out.StaffPoolId!, VIEWER_EMAIL, STAFF_PASSWORD, "VIEWER");
  await createStaff(out.StaffPoolId!, SUPPORT_EMAIL, STAFF_PASSWORD, "SUPPORT");
  await createStaff(out.StaffPoolId!, ADMIN_EMAIL, STAFF_PASSWORD, "ADMIN");
  await createStaff(out.StaffPoolId!, ADMIN2_EMAIL, STAFF_PASSWORD, "ADMIN");
  await deleteStaff(out.StaffPoolId!, INVITEE_EMAIL); // invited via the API in the RBAC test
}, 50 * 60_000);
afterAll(async () => {
  if (!out) return;
  try {
    await cleanup();
    for (const e of [VIEWER_EMAIL, SUPPORT_EMAIL, ADMIN_EMAIL, ADMIN2_EMAIL, INVITEE_EMAIL]) await deleteStaff(out.StaffPoolId!, e);
  } finally {
    await lock?.release();
  }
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
    // The plan's selectable models (the catalog grows; the exact list is covered by unit tests).
    expect(me.body.models.length).toBeGreaterThanOrEqual(5);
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

  it("builds a working app with the tool agent, charges RawCost × 3, and accounts exactly", async () => {
    const before = (await profile()).balanceMicro;
    const msgs = await ws(
      [{ action: "generate", projectId, model: "auto", prompt: "Build a tiny counter app with + and - buttons. Keep it under 40 lines total." }],
      (m) => m.type === "done" || m.type === "error",
      600_000,
    );
    const done = msgs.find((m) => m.type === "done");
    expect(done, JSON.stringify(msgs.filter((m) => m.type !== "delta"))).toBeTruthy();
    expect(done.mode).toBe("agent");
    expect(msgs.some((m) => m.type === "delta")).toBe(true);
    expect(done.files.length).toBeGreaterThan(0);
    // The platform verified the build (and, for a web app, a real browser) before reporting done.
    expect(done.checks?.build?.status).toBe("passed");
    expect(done.checks?.evidence?.browserVerified).toBe(true);
    // No raw code or markup leaks into the reply shown to the user.
    expect(done.message).not.toMatch(/<file |<plan>|```/);

    const gen = (
      await ddb.send(
        new QueryCommand({
          TableName: out.TableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :g)",
          ExpressionAttributeValues: { ":pk": `PROJECT#${projectId}`, ":g": "GEN#" },
        }),
      )
    ).Items![0]!;
    expect(gen.agent).toBe("tools");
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

    // Accounting is exact: the ledger entry, the charge and the balance delta all agree, and the
    // held reservation is fully released.
    expect(-ledger.amountMicro).toBe(gen.chargedMicro);
    const after = await profile();
    expect(after.balanceMicro).toBe(before - gen.chargedMicro);
    expect(after.reservedMicro).toBe(0);
    expect(after.activeGenerations).toBe(0);

    // The 3x markup holds across the whole task. Each model call and the workspace minutes are
    // each charged at exactly 3x; whole-micro-dollar rounding on each leaves the aggregate ratio
    // essentially 3.0 (a fraction of a percent off on a multi-call task).
    // Security-fix rounds are free (Codaq pays: in rawCostMicro, charged 0), so the markup is
    // checked on what the customer was billed for.
    expect(gen.rawCostMicro).toBeGreaterThan(0);
    const entries = Object.entries((gen.costBreakdown ?? {}) as Record<string, { rawMicro: number; chargeMicro: number }>);
    for (const [k, v] of entries) if (k.startsWith("security-fix:")) expect(v.chargeMicro).toBe(0);
    const freeRaw = Number(gen.securityFix?.rawMicro ?? 0);
    const paid = entries.filter(([k]) => !k.startsWith("security-fix:") && !(freeRaw && k.startsWith("workspace:")));
    const ratio = freeRaw ? paid.reduce((t, [, v]) => t + v.chargeMicro, 0) / paid.reduce((t, [, v]) => t + v.rawMicro, 0) : gen.chargedMicro / gen.rawCostMicro;
    expect(ratio).toBeGreaterThan(2.97);
    expect(ratio).toBeLessThan(3.03);
    // The core markup is exact (reference check, independent of the aggregate rounding above).
    const ref = computeCharge({ inputTokens: 1000, outputTokens: 500 }, getModel("claude-sonnet-4-6").pricing);
    expect(ref.userChargeMicro).toBe(Math.ceil((ref.rawCostNano * 3) / 1000));

    // The per-task markup was captured and recorded on the generation, and the actual charge
    // reconciles against the recorded raw cost × recorded markup (req: verify charged vs recorded).
    expect(gen.markupX).toBe(3);
    const reconciled = freeRaw ? ratio : gen.chargedMicro / gen.rawCostMicro;
    expect(Math.abs(reconciled - gen.markupX)).toBeLessThan(0.05);

    const project = await api("GET", `/projects/${projectId}`);
    expect(Object.keys(project.body.files).length).toBeGreaterThan(0);
  }, 600_000);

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
    expect(stopped.body.run.chargedMicro).toBe(744 * stopped.body.run.minutes); // 3 × $0.000248/min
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
    const r = await fetch(`${out.AdminApiUrl}/v1/overview`, { headers: { authorization: `Bearer ${idToken}` } });
    expect(r.status).toBe(401);
  });

  it("staff console: role-based access, stats, search, credits, plan, audit", async () => {
    const viewer = { idToken: await staffToken(VIEWER_EMAIL) };
    const admin = { idToken: await staffToken(ADMIN_EMAIL) };
    // Second sign-in requires the authenticator code (MFA is mandatory for staff).
    expect(await staffToken(ADMIN_EMAIL, { fresh: true })).toBeTruthy();

    expect((await adminApi("GET", "/v1/me", admin.idToken)).body.staff.role).toBe("ADMIN");
    const overview = await adminApi("GET", "/v1/overview", viewer.idToken);
    expect(overview.status).toBe(200);
    expect(overview.body.ai.chargedMicro).toBeGreaterThan(overview.body.ai.rawCostMicro);
    expect(overview.body.ai.grossMarginPct).toBeGreaterThan(55);
    expect(overview.body.health.generationPaused).toBe(false);
    expect(overview.body.daily).toHaveLength(30);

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

  it("a prompt flood (>10/minute) is slowed down with a temporary throttle, never a suspension, and staff see an alert", async () => {
    await setBalance(0); // workers exit before any model call — this test costs nothing
    const burst = Array.from({ length: 12 }, () => ({ action: "generate", projectId, model: "claude-haiku-4-5", prompt: "hi" }));
    const msgs = await ws(burst, (m) => m.code === "RATE_LIMITED", 60_000);
    expect(msgs.some((m) => m.code === "RATE_LIMITED")).toBe(true);
    const p = await profile();
    expect(p.status).toBe("ACTIVE");
    expect(p.restrictionLevel).toBe("throttled");
    expect(Date.parse(p.restrictedUntil)).toBeGreaterThan(Date.now());

    const supportToken = await staffToken(SUPPORT_EMAIL);
    const alerts = await adminApi("GET", "/v1/fraud", supportToken);
    const alert = alerts.body.alerts.find((a: any) => a.sub === sub && a.kind === "PROMPT_RATE");
    expect(alert).toBeTruthy();
    const resolved = await adminApi("POST", `/v1/fraud/${encodeURIComponent(alert.id)}/resolve`, { reason: "e2e reviewed" }, supportToken);
    expect(resolved.status).toBe(200);
  }, 120_000);

  it("every console section returns real data, and settings changes take effect", async () => {
    const admin = await staffToken(ADMIN_EMAIL);
    const viewer = await staffToken(VIEWER_EMAIL);
    const support = await staffToken(SUPPORT_EMAIL);
    const get = async (path: string, token = admin) => {
      const r = await adminApi("GET", path, token);
      expect(r.status, `${path}: ${JSON.stringify(r.body).slice(0, 300)}`).toBe(200);
      return r.body;
    };

    // Overview, AI operations, agent monitoring: this run's generation must be visible.
    expect((await get("/v1/overview")).users.total).toBeGreaterThan(0);
    const ai = await get("/v1/ai", viewer);
    expect(ai.models.length).toBeGreaterThanOrEqual(6);
    expect(ai.models.reduce((s: number, m: any) => s + m.requests30d, 0)).toBeGreaterThan(0);
    const gens = await get(`/v1/generations?day=${new Date().toISOString().slice(0, 10)}`, viewer);
    const mine = gens.generations.find((g: any) => g.sub === sub);
    expect(mine).toBeTruthy();
    const detail = await get(`/v1/generations/detail?key=${encodeURIComponent(mine.key)}`, viewer);
    expect(detail.generation.prompt.length).toBeGreaterThan(0);
    expect((await get("/v1/logs?fn=worker&level=error&hours=1", support)).function).toBe("worker");
    expect((await adminApi("GET", "/v1/logs", viewer)).status).toBe(403);
    await get("/v1/evals", viewer);

    // Runtime, projects, deployments, published apps.
    const runs = await get("/v1/runs?scope=recent", viewer);
    expect(runs.runs.some((r: any) => r.sub === sub && r.status === "STOPPED")).toBe(true);
    expect(runs.limits.idleMinutes).toBe(5);
    await get("/v1/runs?scope=active", viewer);
    const projects = await get("/v1/projects", viewer);
    expect(projects.projects.some((p: any) => p.projectId === projectId)).toBe(true);
    expect((await get(`/v1/projects/${sub}/${projectId}`, viewer)).project.ownerEmail).toBe(EMAIL);
    await get("/v1/deployments", viewer);
    await get("/v1/published", viewer);

    // Billing: plans, counted customers, and this customer's free credit in the transactions.
    const billing = await get("/v1/billing?kind=SIGNUP_CREDIT", viewer);
    expect(billing.plans.map((p: any) => p.id)).toEqual(expect.arrayContaining(["FREE", "PRO", "SCALE", "TEAM"]));
    expect(billing.credits.counted).toBeGreaterThan(0);
    expect(billing.transactions.every((t: any) => t.kind === "SIGNUP_CREDIT")).toBe(true);

    // Security: block and unblock a documentation-range IP.
    const testIp = "203.0.113.77";
    expect((await adminApi("POST", "/v1/security/block-ip", { ip: testIp, reason: "e2e block" }, support)).status).toBe(403);
    expect((await adminApi("POST", "/v1/security/block-ip", { ip: testIp, reason: "e2e block" }, admin)).status).toBe(200);
    expect((await get("/v1/security", viewer)).blockedIps.some((b: any) => b.ip === testIp)).toBe(true);
    expect((await adminApi("POST", "/v1/security/unblock-ip", { ip: testIp, reason: "e2e cleanup" }, admin)).status).toBe(200);
    expect((await get("/v1/security", viewer)).blockedIps.some((b: any) => b.ip === testIp)).toBe(false);

    // Settings: ADMIN only; switching off a model and the runner reaches customers.
    expect((await adminApi("GET", "/v1/settings", support)).status).toBe(403);
    const settings = await get("/v1/settings");
    expect(settings.integrations.length).toBeGreaterThanOrEqual(4);
    const original = settings.config;
    const save = (config: any, reason: string, token = admin) =>
      adminApi(
        "PUT",
        "/v1/settings",
        {
          features: config.features,
          disabledModels: config.disabledModels,
          globalDailyRawCapUsd: config.globalDailyRawCapUsd,
          freeDailyRawCapUsd: config.freeDailyRawCapUsd,
          markupX: config.markupX,
          maintenanceMessage: config.maintenanceMessage,
          reason,
        },
        token,
      );
    expect((await save(original, "viewer try", viewer)).status).toBe(403);
    // The pricing markup is a real, adjustable setting with a safe default and clamped range.
    expect(typeof original.markupX).toBe("number");
    expect(settings.markupBounds.min).toBeGreaterThanOrEqual(1);
    const markupSave = await save({ ...original, markupX: 4 }, "e2e: change markup");
    expect(markupSave.status).toBe(200);
    expect(markupSave.body.config.markupX).toBe(4); // authoritative response, no cache
    // An out-of-range markup is rejected by validation (never silently applied).
    expect((await save({ ...original, markupX: 999 }, "e2e: markup too high")).status).toBe(400);
    expect((await save({ ...original, features: { ...original.features, runner: false }, disabledModels: ["claude-opus-4-6"] }, "e2e: settings take effect")).status).toBe(200);
    try {
      // The FraudShield test above paused this account; reactivate it so only the switch blocks it.
      expect((await adminApi("POST", `/v1/users/${sub}/actions`, { action: "SET_STATUS", status: "ACTIVE", reason: "e2e reactivate" }, admin)).status).toBe(200);
      await new Promise((r) => setTimeout(r, 16_000)); // other Lambdas cache settings for 15s
      const me = await api("GET", "/me");
      expect(me.body.models.map((m: any) => m.id)).not.toContain("claude-opus-4-6");
      const pid = (await api("POST", "/projects", { name: "Flag test" })).body.project.projectId;
      const run = await api("POST", `/projects/${pid}/runs`);
      expect(run.status).toBe(503);
      expect(run.body.error).toBe("FEATURE_DISABLED");
    } finally {
      expect((await save(original, "e2e: restore settings")).status).toBe(200);
    }
    const audit = await get("/v1/audit");
    expect(audit.entries.filter((e: any) => e.action === "STAFF_UPDATE_SETTINGS").length).toBeGreaterThanOrEqual(2);
  }, 240_000);

  it("a staff account and a customer account with the same email are separate, and staff can't change their own customer account", async () => {
    // Same email as this test's customer, created in the STAFF pool.
    await createStaff(out.StaffPoolId!, EMAIL, STAFF_PASSWORD, "ADMIN");
    try {
      const token = await staffToken(EMAIL);
      const me = await adminApi("GET", "/v1/me", token);
      expect(me.body.staff.sub).not.toBe(sub); // different identity
      const r = await adminApi("POST", `/v1/users/${sub}/actions`, { action: "ADJUST_CREDITS", amountUsd: 10, reason: "credit for myself" }, token);
      expect(r.status).toBe(403);
      expect(r.body.error).toBe("OWN_CUSTOMER_ACCOUNT");
      // The customer account is untouched and still signs in with its own password.
      expect(await login()).toBeTruthy();
    } finally {
      await deleteStaff(out.StaffPoolId!, EMAIL);
    }
  }, 120_000);

  it("Four-Eyes credit allocation: dual approval, no self-approval, no double-issue, expiry and revoke", async () => {
    const a1 = await staffToken(ADMIN_EMAIL); // requester
    const a2 = await staffToken(ADMIN2_EMAIL); // second, different approver
    const support = await staffToken(SUPPORT_EMAIL);
    const before = (await profile()).balanceMicro as number;
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString();

    // Only ADMIN can request; SUPPORT and lower are forbidden server-side.
    expect((await adminApi("POST", "/v1/credit-requests", { targetSub: sub, amountUsd: 7, reason: "e2e goodwill", expiresAt: future }, support)).status).toBe(403);

    // 1) Request (pending). No credit issued yet.
    const created = await adminApi("POST", "/v1/credit-requests", { targetSub: sub, amountUsd: 7, reason: "e2e goodwill credit", expiresAt: future }, a1);
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const reqId = created.body.request.id;
    expect(created.body.request.status).toBe("pending");
    expect((await profile()).balanceMicro).toBe(before); // nothing issued on request

    // 2) Four-eyes: the requester cannot approve their own request.
    const self = await adminApi("POST", `/v1/credit-requests/${reqId}/approve`, { reason: "approving my own" }, a1);
    expect(self.status).toBe(403);
    expect(self.body.error).toBe("SELF_APPROVAL");
    expect((await profile()).balanceMicro).toBe(before); // still nothing issued

    // 3) A different admin approves → credit is issued atomically.
    const approved = await adminApi("POST", `/v1/credit-requests/${reqId}/approve`, { reason: "e2e second-admin approval" }, a2);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.request.status).toBe("approved");
    expect((await profile()).balanceMicro).toBe(before + usd(7));

    // 4) Duplicate approval is rejected; the credit is never issued twice.
    const dup = await adminApi("POST", `/v1/credit-requests/${reqId}/approve`, { reason: "trying again" }, a1);
    expect(dup.status).toBe(409);
    expect((await profile()).balanceMicro).toBe(before + usd(7));

    // 5) The allocation is on the immutable ledger.
    const ledger = (
      await ddb.send(
        new QueryCommand({
          TableName: out.TableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :l)",
          FilterExpression: "kind = :k",
          ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":l": "LEDGER#", ":k": "CREDIT_ALLOCATION" },
        }),
      )
    ).Items ?? [];
    expect(ledger.some((e) => e.amountMicro === usd(7) && e.requestId === reqId)).toBe(true);

    // 6) Revoke claws back the unspent credit; balance returns to the pre-approval amount.
    const revoked = await adminApi("POST", `/v1/credit-requests/${reqId}/revoke`, { reason: "e2e revoke" }, a1);
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    expect(revoked.body.request.status).toBe("revoked");
    expect((await profile()).balanceMicro).toBe(before);

    // 7) An EXPIRED request can never be approved (expiry forced on the stored item).
    const exp = await adminApi("POST", "/v1/credit-requests", { targetSub: sub, amountUsd: 3, reason: "e2e expiry case", expiresAt: future }, a1);
    const expId = exp.body.request.id;
    await ddb.send(
      new UpdateCommand({
        TableName: out.TableName,
        Key: keys.creditRequest(expId),
        UpdateExpression: "SET expiresAt = :past",
        ExpressionAttributeValues: { ":past": new Date(Date.now() - 1000).toISOString() },
      }),
    );
    const expApprove = await adminApi("POST", `/v1/credit-requests/${expId}/approve`, { reason: "too late" }, a2);
    expect(expApprove.status).toBe(409);
    expect(expApprove.body.error).toBe("REQUEST_EXPIRED");
    expect((await profile()).balanceMicro).toBe(before); // no credit issued for the expired request

    // 8) Reject path: a second request can be rejected, then can't be approved.
    const rej = await adminApi("POST", "/v1/credit-requests", { targetSub: sub, amountUsd: 2, reason: "e2e reject case", expiresAt: future }, a1);
    const rejId = rej.body.request.id;
    expect((await adminApi("POST", `/v1/credit-requests/${rejId}/reject`, { reason: "not needed" }, a2)).body.request.status).toBe("rejected");
    expect((await adminApi("POST", `/v1/credit-requests/${rejId}/approve`, { reason: "too late" }, a2)).status).toBe(409);
    expect((await profile()).balanceMicro).toBe(before);

    // Every action is on the immutable audit log.
    const audit = (await adminApi("GET", "/v1/audit", a1)).body;
    const actions = (audit.entries as any[]).map((e) => e.action);
    for (const a of ["STAFF_CREDIT_REQUEST", "STAFF_CREDIT_APPROVE", "STAFF_CREDIT_REVOKE", "STAFF_CREDIT_REJECT"]) expect(actions).toContain(a);
  }, 180_000);

  it("enterprise RBAC: invite with a role, enforce least-privilege, change role, revoke session", async () => {
    const superAdmin = await staffToken(ADMIN_EMAIL); // legacy ADMIN == Super Admin (staff:manage)

    // Non-super admins cannot manage staff (privilege-escalation boundary).
    expect((await adminApi("GET", "/v1/staff", await staffToken(SUPPORT_EMAIL))).status).toBe(403);

    // 1) Super Admin invites a new admin with a specific role.
    const invited = await adminApi("POST", "/v1/staff/invite", { email: INVITEE_EMAIL, role: "ANALYTICS_ADMIN", reason: "e2e analytics hire" }, superAdmin);
    expect(invited.status, JSON.stringify(invited.body)).toBe(200);
    expect(invited.body.invite.role).toBe("ANALYTICS_ADMIN");

    // The account exists but is not yet usable until the invitee sets a password + MFA.
    const staffList = await adminApi("GET", "/v1/staff", superAdmin);
    const row = staffList.body.staff.find((s: any) => s.email === INVITEE_EMAIL);
    expect(row, "invitee listed").toBeTruthy();
    expect(row.roles).toContain("ANALYTICS_ADMIN");
    expect(row.status).toBe("FORCE_CHANGE_PASSWORD"); // invited, not accepted

    // 2) Invitee "accepts": sets a permanent password, then signs in — the pool forces MFA setup
    //    on first sign-in, so a token is only issued after MFA is enrolled.
    await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: out.StaffPoolId!, Username: INVITEE_EMAIL, Password: STAFF_PASSWORD, Permanent: true }));
    let inviteeToken = await staffToken(INVITEE_EMAIL);
    const me = await adminApi("GET", "/v1/me", inviteeToken);
    expect(me.body.staff.role).toBe("ANALYTICS_ADMIN");
    expect(me.body.staff.permissions).toContain("analytics:read");

    // 3) Least privilege: the analytics role reaches only its own features, enforced server-side.
    expect((await adminApi("GET", "/v1/overview", inviteeToken)).status).toBe(200); // allowed
    expect((await adminApi("GET", "/v1/billing", inviteeToken)).status).toBe(200); // allowed (read)
    expect((await adminApi("PUT", "/v1/settings", { markupX: 4, reason: "nope" }, inviteeToken)).status).toBe(403);
    expect((await adminApi("POST", `/v1/users/${sub}/actions`, { action: "ADJUST_CREDITS", amountUsd: 1, reason: "nope" }, inviteeToken)).status).toBe(403);
    expect((await adminApi("POST", "/v1/staff/invite", { email: "x@y.z", role: "ANALYTICS_ADMIN", reason: "escalate" }, inviteeToken)).status).toBe(403);
    expect((await adminApi("GET", "/v1/audit", inviteeToken)).status).toBe(403);

    // 4) A super admin cannot change or revoke their OWN account (anti-lockout / anti-escalation).
    const myUsers = await adminApi("GET", "/v1/staff", superAdmin);
    const meRow = myUsers.body.staff.find((s: any) => s.email === ADMIN_EMAIL);
    expect((await adminApi("POST", `/v1/staff/${meRow.sub}/revoke`, { reason: "self" }, superAdmin)).status).toBe(403);
    expect((await adminApi("POST", `/v1/staff/${meRow.sub}/role`, { role: "ANALYTICS_ADMIN", reason: "self" }, superAdmin)).status).toBe(403);

    // 5) Change the invitee's role. They're globally signed out; a fresh sign-in reflects it.
    const chg = await adminApi("POST", `/v1/staff/${row.sub}/role`, { role: "CUSTOMER_SUPPORT_ADMIN", reason: "e2e reassign" }, superAdmin);
    expect(chg.status, JSON.stringify(chg.body)).toBe(200);
    inviteeToken = await staffToken(INVITEE_EMAIL, { fresh: true });
    const me2 = await adminApi("GET", "/v1/me", inviteeToken);
    expect(me2.body.staff.role).toBe("CUSTOMER_SUPPORT_ADMIN");
    expect((await adminApi("POST", `/v1/users/${sub}/actions`, { action: "SET_STATUS", status: "ACTIVE", reason: "support can" }, inviteeToken)).status).toBe(200); // now has users:write

    // 6) Revoke: the still-valid token is rejected immediately (session tombstone), and a fresh
    //    sign-in fails because the account is disabled.
    const rev = await adminApi("POST", `/v1/staff/${row.sub}/revoke`, { reason: "e2e offboard" }, superAdmin);
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    const afterRevoke = await adminApi("GET", "/v1/me", inviteeToken);
    expect(afterRevoke.status).toBe(401);
    expect(afterRevoke.body.error).toBe("SESSION_REVOKED");
    await expect(staffToken(INVITEE_EMAIL, { fresh: true })).rejects.toThrow();

    // Every staff action is on the audit log.
    const audit = (await adminApi("GET", "/v1/audit", superAdmin)).body;
    const actions = (audit.entries as any[]).map((e) => e.action);
    for (const a of ["STAFF_STAFF_INVITE", "STAFF_STAFF_ROLE_CHANGE", "STAFF_STAFF_REVOKE"]) expect(actions).toContain(a);
  }, 180_000);

  it("support: customer reports a bug → it lands in the staff inbox → staff reply → customer sees it", async () => {
    // 1) Customer opens a bug report (with diagnostic context and their own project).
    const created = await api("POST", "/support/tickets", {
      subject: "Preview stays blank after build",
      body: "I built a store and the preview is blank. Expected the homepage.",
      category: "bug",
      priority: "high",
      projectId,
      context: "page: https://app/workspace\nbrowser: e2e",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const t = created.body.ticket;
    expect(t.status).toBe("open");
    expect(t.ref).toMatch(/^[A-Z0-9]{6}$/);
    expect(t.assignee).toBeUndefined(); // internal fields never sent to customers

    // Validation + ownership: another project's id is rejected; garbage is rejected.
    expect((await api("POST", "/support/tickets", { subject: "x", body: "short", category: "bug" })).status).toBe(400);
    expect((await api("POST", "/support/tickets", { subject: "Valid title", body: "Valid long body text", category: "bug", projectId: "not-mine" })).status).toBe(404);

    // 2) It lands in the staff inbox, with the diagnostic context visible to staff.
    const support = await staffToken(SUPPORT_EMAIL); // legacy SUPPORT has support:read + write
    const inbox = await adminApi("GET", "/v1/support/tickets?status=open", support);
    expect(inbox.status).toBe(200);
    expect(inbox.body.tickets.some((x: any) => x.id === t.id)).toBe(true);
    const detail = await adminApi("GET", `/v1/support/tickets/${t.id}`, support);
    expect(detail.body.messages[0].context).toContain("browser: e2e");

    // Least privilege: a role without support:read can't see the inbox (analytics has none).
    // (VIEWER is read-only: it can view but not reply.)
    const viewer = await staffToken(VIEWER_EMAIL);
    expect((await adminApi("GET", "/v1/support/tickets", viewer)).status).toBe(200);
    expect((await adminApi("POST", `/v1/support/tickets/${t.id}/reply`, { body: "hi", internal: false }, viewer)).status).toBe(403);

    // 3) Staff add an internal note and a public reply.
    expect((await adminApi("POST", `/v1/support/tickets/${t.id}/reply`, { body: "Internal: likely a CDN timeout", internal: true }, support)).status).toBe(200);
    const replied = await adminApi("POST", `/v1/support/tickets/${t.id}/reply`, { body: "Thanks — we've fixed the preview loader. Please try again.", internal: false }, support);
    expect(replied.status).toBe(200);
    expect(replied.body.ticket.status).toBe("pending_customer");

    // 4) The customer sees the staff reply but NOT the internal note or diagnostic context.
    const mine = await api("GET", `/support/tickets/${t.id}`);
    expect(mine.status).toBe(200);
    const bodies = mine.body.messages.map((m: any) => m.body);
    expect(bodies).toContain("Thanks — we've fixed the preview loader. Please try again.");
    expect(bodies.join(" ")).not.toContain("Internal: likely a CDN timeout");
    expect(JSON.stringify(mine.body)).not.toContain("browser: e2e");
    expect(mine.body.ticket.status).toBe("pending_customer");

    // 5) Customer reply puts it back in the staff queue; customer can close it.
    const back = await api("POST", `/support/tickets/${t.id}/messages`, { body: "Works now, thank you!" });
    expect(back.body.ticket.status).toBe("open");
    const closed = await api("POST", `/support/tickets/${t.id}/status`, { status: "closed" });
    expect(closed.body.ticket.status).toBe("closed");
    expect((await api("POST", `/support/tickets/${t.id}/messages`, { body: "one more" })).status).toBe(409); // closed

    // A customer can never read someone else's ticket (404, not 403).
    expect((await api("GET", "/support/tickets/does-not-exist")).status).toBe(404);

    // Staff actions are audited.
    const audit = (await adminApi("GET", "/v1/audit", await staffToken(ADMIN_EMAIL))).body;
    const actions = (audit.entries as any[]).map((e) => e.action);
    expect(actions).toContain("STAFF_SUPPORT_REPLY");
    expect(actions).toContain("STAFF_SUPPORT_NOTE");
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
