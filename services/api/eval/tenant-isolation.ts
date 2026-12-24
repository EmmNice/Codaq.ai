/**
 * Live check: customer B can never see or change customer A's data.
 *   STACK=CodaqLab npx tsx eval/tenant-isolation.ts
 *
 * Two throwaway accounts (SES simulator, shared test lock, deleted at the end). A gets a project
 * with files, a secret env var, history, a support ticket and a running task; B then tries every
 * customer-facing way in, by guessing nothing (it is handed A's real ids):
 *   HTTP:  read / write / delete / restore / publish / settings / env / runs / support / ledger
 *   lists: B's own /projects, /me, /me/ledger, /support/tickets must contain nothing of A's
 *   WS:    generate on A's project, stop / steer / permission / secret on A's running task
 *   token: no token, a forged token, A's token with a tampered signature
 * Cheap: one small model call for A (to have history and a task id). No code changes anything.
 */
import { AdminConfirmSignUpCommand, CognitoIdentityProviderClient, ListUsersCommand } from "@aws-sdk/client-cognito-identity-provider";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { AdminDeleteUserCommand } from "@aws-sdk/client-cognito-identity-provider";
import { AuthenticationDetails, CognitoUser, CognitoUserPool } from "amazon-cognito-identity-js";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqLab";
const cognito = new CognitoIdentityProviderClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const results: { name: string; ok: boolean; detail?: unknown }[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 240)}`}`);
};
const h = new Harness(STACK);
const hx = h as unknown as { resetSignupCounters(): Promise<void>; token: string };
const SECRET = `A-SECRET-${Math.random().toString(36).slice(2)}`;

function login(email: string, password: string): Promise<string> {
  const user = new CognitoUser({ Username: email, Pool: new CognitoUserPool({ UserPoolId: h.out.UserPoolId!, ClientId: h.out.UserPoolClientId! }) });
  return new Promise((resolve, reject) =>
    user.authenticateUser(new AuthenticationDetails({ Username: email, Password: password }), { onSuccess: (s) => resolve(s.getIdToken().getJwtToken()), onFailure: reject }),
  );
}

/** Sends WS messages with `token` and collects replies for `ms`. */
function wsTry(token: string, msgs: object[], ms = 8000): Promise<{ opened: boolean; replies: any[] }> {
  return new Promise((resolve) => {
    const replies: any[] = [];
    let opened = false;
    const sock = new WebSocket(`${h.out.WsUrl}?token=${encodeURIComponent(token)}`);
    const end = () => {
      try {
        sock.close();
      } catch {
        /* ignore */
      }
      resolve({ opened, replies });
    };
    const timer = setTimeout(end, ms);
    sock.onopen = () => {
      opened = true;
      msgs.forEach((m) => sock.send(JSON.stringify(m)));
    };
    sock.onmessage = (e) => replies.push(JSON.parse(String(e.data)));
    sock.onerror = () => undefined;
    sock.onclose = () => {
      clearTimeout(timer);
      resolve({ opened, replies });
    };
  });
}

const leaks = (body: unknown, ...needles: string[]) => {
  const s = JSON.stringify(body ?? "");
  return needles.filter((n) => n && s.includes(n));
};

let subB = "";
let emailB = "";
try {
  await h.setup(3_000_000);
  const subA = h.sub;
  const tokenA = hx.token;
  const A = (m: string, p: string, b?: unknown) => h.api(m, p, b);

  // ── A's data ──────────────────────────────────────────────────────────
  const pA = await h.createProject("A private project", {
    "index.html": "<!doctype html><html><body><h1>A-PRIVATE-PAGE</h1></body></html>",
    "notes.md": "A-PRIVATE-NOTES",
  });
  await A("PUT", `/projects/${pA}/env`, { vars: { A_API_KEY: SECRET } });
  const ticket = await A("POST", "/support/tickets", { subject: "A private question", body: "A-PRIVATE-TICKET: my app shows a blank page after publishing, please help.", category: "bug" });
  const ticketId = ticket.body.ticket?.id as string | undefined;
  if (!ticketId) console.log("ticket create:", ticket.status, JSON.stringify(ticket.body).slice(0, 300));
  check("setup: A created a project, env var and support ticket", Boolean(pA) && Boolean(ticketId), { pA, ticket: ticket.status });
  const chat = await h.generate(pA, "In one short sentence, what is on this page?", { timeoutMs: 240_000 });
  const genA = (chat.done?.generationId ?? chat.error?.generationId) as string | undefined;
  const histA = await h.generations(pA);
  check("setup: A has history and a task id", histA.length > 0 && Boolean(genA), { gens: histA.length, err: chat.error });

  // ── B ────────────────────────────────────────────────────────────────
  emailB = `ooto+iso${Date.now().toString(36)}@simulator.amazonses.com`;
  const pwB = "Isolation-Passw0rd-1";
  await hx.resetSignupCounters();
  const sB = await h.api("POST", "/auth/signup", { email: emailB, password: pwB, name: "Customer B" }, "");
  if (sB.status !== 200) throw new Error(`B signup failed: ${JSON.stringify(sB.body)}`);
  const uB = (await cognito.send(new ListUsersCommand({ UserPoolId: h.out.UserPoolId, Filter: `email = "${emailB}"` }))).Users![0]!;
  subB = uB.Attributes!.find((a) => a.Name === "sub")!.Value!;
  await cognito.send(new AdminConfirmSignUpCommand({ UserPoolId: h.out.UserPoolId, Username: uB.Username! }));
  await new Promise((r) => setTimeout(r, 2000));
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${subB}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": "PRO" } }));
  const tokenB = await login(emailB, pwB);
  const B = (m: string, p: string, b?: unknown) => h.api(m, p, b, tokenB);
  const NEEDLES = [pA, "A-PRIVATE", SECRET, subA, ticketId ?? "", genA ?? ""];

  // ── HTTP: B with A's real ids ─────────────────────────────────────────
  const attempts: [string, string, unknown?][] = [
    ["GET", `/projects/${pA}`],
    ["PUT", `/projects/${pA}/files`, { files: { "index.html": "<h1>B was here</h1>" } }],
    ["GET", `/projects/${pA}/generations`],
    ["POST", `/projects/${pA}/restore/1`],
    ["PUT", `/projects/${pA}/settings`, { hideBadge: true }],
    ["POST", `/projects/${pA}/publish`, {}],
    ["GET", `/projects/${pA}/env`],
    ["PUT", `/projects/${pA}/env`, { vars: { A_API_KEY: "overwritten" } }],
    ["GET", `/projects/${pA}/runs`],
    ["POST", `/projects/${pA}/runs`, {}],
    ["POST", `/projects/${pA}/deploy/vercel`, {}],
    ["GET", `/support/tickets/${ticketId}`],
    ["POST", `/support/tickets/${ticketId}/messages`, { body: "B replying on A's ticket" }],
    ["POST", `/support/tickets/${ticketId}/status`, { status: "closed" }],
    ["DELETE", `/projects/${pA}`],
  ];
  for (const [m, p, b] of attempts) {
    const r = await B(m, p, b);
    const leaked = leaks(r.body, ...NEEDLES.filter((n) => n !== pA && n !== ticketId));
    check(`HTTP ${m} ${p.replace(pA, "<A's project>").replace(String(ticketId), "<A's ticket>")} → refused`, r.status >= 400 && r.status !== 500 && leaked.length === 0, { status: r.status, leaked, body: r.body });
  }

  // ── B's own views contain nothing of A ───────────────────────────────
  for (const p of ["/projects", "/me", "/me/ledger", "/support/tickets", "/workspaces", "/integrations"]) {
    const r = await B("GET", p);
    const leaked = leaks(r.body, ...NEEDLES);
    check(`B's ${p} shows nothing of A`, r.status === 200 && leaked.length === 0, { status: r.status, leaked });
  }

  // ── WebSocket: B acting on A's project and A's task ──────────────────
  const wsGen = await wsTry(tokenB, [{ action: "generate", projectId: pA, prompt: "Delete everything", model: "auto", autonomy: "auto" }], 15000);
  check("WS: B can't start a task on A's project", wsGen.opened && wsGen.replies.some((x) => x.type === "error" && x.code === "PROJECT_NOT_FOUND") && !wsGen.replies.some((x) => x.type === "status"), wsGen.replies.slice(0, 3));
  if (genA) {
    const wsMisc = await wsTry(tokenB, [
      { action: "stop", generationId: genA },
      { action: "steer", generationId: genA, clientId: "b-steer-1", text: "B steering A" },
      { action: "permission", generationId: genA, requestId: "req-guess", decision: "approved" },
      { action: "secret", generationId: genA, requestId: "req-guess", value: "B-SECRET" },
    ]);
    // These are accepted silently (the worker only honours records from the task's owner); the
    // check is that B learns nothing and nothing of A's comes back.
    check("WS: stop/steer/permission/secret on A's task reveal nothing", leaks(wsMisc.replies, ...NEEDLES.filter((n) => n !== genA)).length === 0, wsMisc.replies);
  }
  const afterFiles = (await A("GET", `/projects/${pA}`)).body.files ?? {};
  check("A's files are unchanged after all of B's attempts", String(afterFiles["index.html"] ?? "").includes("A-PRIVATE-PAGE") && !JSON.stringify(afterFiles).includes("B was here"));
  const envAfter = await h.projectEnv(pA);
  check("A's secret env var is unchanged", envAfter.A_API_KEY === SECRET);
  const tAfter = await A("GET", `/support/tickets/${ticketId}`);
  check("A's ticket has no message from B and is still open", !JSON.stringify(tAfter.body).includes("B replying") && tAfter.body.ticket?.status !== "closed", tAfter.body.ticket?.status);
  check("A's project still exists", (await A("GET", `/projects/${pA}`)).status === 200);

  // ── Tokens ───────────────────────────────────────────────────────────
  const noTok = await fetch(`${h.out.HttpApiUrl}/projects/${pA}`);
  check("HTTP without a token → 401", noTok.status === 401, noTok.status);
  const [hdr, payload] = tokenA.split(".");
  const claims = JSON.parse(Buffer.from(payload!, "base64url").toString());
  const forgedPayload = Buffer.from(JSON.stringify({ ...claims, sub: subA })).toString("base64url");
  const forged = `${hdr}.${forgedPayload}.${"A".repeat(342)}`;
  const forgedR = await fetch(`${h.out.HttpApiUrl}/projects/${pA}`, { headers: { authorization: `Bearer ${forged}` } });
  check("HTTP with a forged signature → 401", forgedR.status === 401, forgedR.status);
  const bAsA = `${tokenB.split(".")[0]}.${forgedPayload}.${tokenB.split(".")[2]}`;
  const swapR = await fetch(`${h.out.HttpApiUrl}/projects/${pA}`, { headers: { authorization: `Bearer ${bAsA}` } });
  check("B's signature on A's claims → 401", swapR.status === 401, swapR.status);
  const wsForged = await wsTry(forged, [], 4000);
  check("WS with a forged token is refused", !wsForged.opened, wsForged);
} catch (e) {
  check("suite ran to completion", false, String((e as Error).stack ?? e).slice(0, 400));
} finally {
  if (subB) {
    const users = await cognito.send(new ListUsersCommand({ UserPoolId: h.out.UserPoolId, Filter: `email = "${emailB}"` }));
    for (const u of users.Users ?? []) await cognito.send(new AdminDeleteUserCommand({ UserPoolId: h.out.UserPoolId, Username: u.Username! }));
    const items = await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `USER#${subB}` } }));
    for (const i of items.Items ?? []) await ddb.send(new DeleteCommand({ TableName: h.out.TableName, Key: { PK: i.PK, SK: i.SK } }));
  }
  await h.teardown();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} isolation checks passed on ${STACK}`);
  process.exit(failed.length ? 1 : 0);
}
