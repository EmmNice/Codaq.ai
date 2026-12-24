/**
 * Live acceptance: plan entitlements (models, workspaces, collaborators, badge), workspace
 * collaboration and its isolation, and onboarding (resume + unique usernames).
 *   STACK=CodaqDev npx tsx eval/plans-workspaces.ts
 * Two throwaway accounts (SES simulator), shared test lock; a few cheap model calls.
 */
import { AdminConfirmSignUpCommand, CognitoIdentityProviderClient, ListUsersCommand } from "@aws-sdk/client-cognito-identity-provider";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { AuthenticationDetails, CognitoUser, CognitoUserPool } from "amazon-cognito-identity-js";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const cognito = new CognitoIdentityProviderClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 220)}`}`);
  if (!ok) fail.push(name);
};

const h = new Harness(STACK);
const hx = h as unknown as { resetSignupCounters(): Promise<void>; token: string };
const APP = {
  "index.html": '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
  "src/main.jsx": "import React from 'react';import {createRoot} from 'react-dom/client';import App from './App.jsx';createRoot(document.getElementById('root')).render(<App/>);",
  "src/App.jsx": "export default function App(){return <main className='p-8'><h1>Badge test app</h1></main>}",
  "package.json": '{"name":"badge-test","dependencies":{"react":"^18.3.1","react-dom":"^18.3.1"}}',
};

const setPlan = (sub: string, plan: string) =>
  ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": plan } }));
function login(email: string, password: string): Promise<string> {
  const user = new CognitoUser({ Username: email, Pool: new CognitoUserPool({ UserPoolId: h.out.UserPoolId!, ClientId: h.out.UserPoolClientId! }) });
  return new Promise((resolve, reject) => user.authenticateUser(new AuthenticationDetails({ Username: email, Password: password }), { onSuccess: (s) => resolve(s.getIdToken().getJwtToken()), onFailure: reject }));
}

let subB = "";
try {
  await h.setup(3_000_000);
  const subA = h.sub;
  const A = (m: string, p: string, b?: unknown) => h.api(m, p, b);

  // ── Free plan ───────────────────────────────────────────────────────────
  await setPlan(subA, "FREE");
  const meFree = (await A("GET", "/me")).body;
  const claudeOpen = meFree.models.filter((m: { provider: string; available: boolean }) => m.provider === "Anthropic" && m.available);
  check("Free: no Claude model is available", claudeOpen.length === 0, meFree.models.map((m: { id: string; available: boolean }) => `${m.id}:${m.available}`));
  // Free includes the agent on gpt-oss-120b (entitlements FREE.agentModel); no workspaces or seats.
  check("Free: limits say agent on gpt-oss-120b, no workspaces, collaborators or badge removal", meFree.limits.agent === true && meFree.limits.agentModel === "gpt-oss-120b" && meFree.limits.extraWorkspaces === 0 && meFree.limits.membersPerWorkspace === 0 && meFree.limits.removeBadge === false, meFree.limits);
  const freeOpen = meFree.models.filter((m: { available: boolean }) => m.available).map((m: { id: string }) => m.id).sort();
  check("Free: exactly gpt-oss-120b, Llama 4 and Nova Pro", JSON.stringify(freeOpen) === JSON.stringify(["gpt-oss-120b", "llama-4-maverick", "nova-pro"]), freeOpen);
  const pendingShown = meFree.models.filter((m: { id: string }) => /5-5|fable|gpt-6/.test(m.id)).map((m: { id: string }) => m.id);
  check("models still waiting for AWS access are not offered", pendingShown.length === 0, pendingShown);
  const pFree = await h.createProject("Free plan app", APP);
  const askClaude = await h.generate(pFree, "What does this app do?", { model: "claude-sonnet-4-6", timeoutMs: 120_000 });
  check("Free: requesting Claude is refused (MODEL_NOT_IN_PLAN)", askClaude.error?.code === "MODEL_NOT_IN_PLAN", askClaude.error);
  const auto = await h.generate(pFree, "In one sentence, what does this app show?", { timeoutMs: 180_000 });
  check("Free: chat works on Auto with a non-Claude model", Boolean(auto.done) && !String(auto.model ?? "").startsWith("claude"), { model: auto.model, error: auto.error });
  const oss = await h.generate(pFree, "In one short sentence: what is React?", { model: "gpt-oss-120b", timeoutMs: 180_000 });
  check("Free: OpenAI gpt-oss-120b answers in chat", Boolean(oss.done) && oss.model === "gpt-oss-120b" && String((oss.done as { message?: string } | undefined)?.message ?? "").length > 5, { model: oss.model, error: oss.error });
  const bal0 = (await A("GET", "/me")).body.balanceMicro;
  const build = await h.generate(pFree, 'Change the heading in src/App.jsx to "Hello from Free". Change nothing else.', { timeoutMs: 180_000 });
  const bal1 = (await A("GET", "/me")).body.balanceMicro;
  const filesAfter = (await A("GET", `/projects/${pFree}`)).body.files ?? {};
  check("Free: the agent builds on gpt-oss-120b", Boolean(build.done) && build.model === "gpt-oss-120b", build.error ?? { model: build.model });
  check("Free: the build changed the file", String(filesAfter["src/App.jsx"] ?? "").includes("Hello from Free"));
  check("Free: the build was charged", bal1 < bal0, { bal0, bal1 });
  const wsFree = await A("POST", "/workspaces", { name: "Should fail" });
  check("Free: creating a workspace is refused (Pro needed)", wsFree.status === 403 && wsFree.body.error === "PLAN_REQUIRED", wsFree.body);
  const hideFree = await A("PUT", `/projects/${pFree}/settings`, { hideBadge: true });
  check("Free: hiding the badge is refused", hideFree.status === 403, hideFree.body);
  const pubFree = await A("POST", `/projects/${pFree}/publish`, {});
  const freeHtml = pubFree.body.url ? await (await fetch(pubFree.body.url)).text() : "";
  check("Free: the published app carries the \"Made with Codaq\" badge", freeHtml.includes("Made with Codaq"), { status: pubFree.status, err: pubFree.body.message });

  // ── Pro plan ────────────────────────────────────────────────────────────
  await setPlan(subA, "PRO");
  const mePro = (await A("GET", "/me")).body;
  const proClaude = mePro.models.filter((m: { provider: string; available: boolean }) => m.provider === "Anthropic" && m.available).map((m: { id: string }) => m.id).sort();
  check("Pro: exactly Claude Sonnet 4.6 and Haiku 4.5 (no Opus)", JSON.stringify(proClaude) === JSON.stringify(["claude-haiku-4-5", "claude-sonnet-4-6"]), proClaude);
  check("Pro: the agent is included", mePro.limits.agent === true, mePro.limits);
  const askOpus = await h.generate(pFree, "Say hi", { model: "claude-opus-4-6", timeoutMs: 120_000 });
  check("Pro: Opus (Scale model) is refused", askOpus.error?.code === "MODEL_NOT_IN_PLAN", askOpus.error);
  const hidePro = await A("PUT", `/projects/${pFree}/settings`, { hideBadge: true });
  check("Pro: hiding the badge is allowed (republish needed)", hidePro.status === 200 && hidePro.body.republishNeeded === true, hidePro.body);
  const pubPro = await A("POST", `/projects/${pFree}/publish`, {});
  await new Promise((r) => setTimeout(r, 1500));
  const proHtml = pubPro.body.url ? await (await fetch(`${pubPro.body.url}?v=${Date.now()}`)).text() : "";
  check("Pro: republished app has no badge", pubPro.status === 200 && !proHtml.includes("Made with Codaq") && proHtml.includes("root"), { status: pubPro.status });
  const ws = await A("POST", "/workspaces", { name: "Agency" });
  const wsId = ws.body.workspace?.workspaceId as string;
  check("Pro: creating a workspace works", ws.status === 201 && Boolean(wsId), ws.body);
  const invPro = await A("POST", `/workspaces/${wsId}/invites`, { email: "someone@example.com" });
  check("Pro: inviting collaborators is refused (Scale needed)", invPro.status === 403 && invPro.body.error === "PLAN_REQUIRED", invPro.body);
  const pShared = await h.createProject("Agency client site", { ...APP, "notes.md": "AGENCY-SHARED" });
  const mv = await A("PUT", `/projects/${pShared}/settings`, { workspaceId: wsId });
  check("Pro: moving a project into the workspace works", mv.status === 200, mv.body);
  const pPrivate = await h.createProject("A private personal project", { "notes.md": "A-PERSONAL-SECRET" });

  // ── Scale plan: collaborators ──────────────────────────────────────────
  await setPlan(subA, "SCALE");
  const meScale = (await A("GET", "/me")).body;
  // Opus is Team-only (Codaq Max); Scale has Sonnet and Haiku with Fast and Pro.
  const scaleModel = (id: string) => meScale.models.find((m: { id: string }) => m.id === id)?.available;
  check("Scale: Sonnet available, Opus locked (Team), Boost on", scaleModel("claude-sonnet-4-6") === true && scaleModel("claude-opus-4-6") !== true && meScale.limits.boost === true && meScale.limits.parallelTasks === 4, { limits: meScale.limits, models: meScale.models.filter((m: { available: boolean }) => m.available).map((m: { id: string }) => m.id) });
  const emailB = `ooto+ws${Date.now().toString(36)}@simulator.amazonses.com`;
  const pwB = "Collab-Passw0rd-1";
  await hx.resetSignupCounters();
  const sB = await h.api("POST", "/auth/signup", { email: emailB, password: pwB, name: "Collaborator" }, "");
  check("collaborator B signs up", sB.status === 200, sB.body);
  const uB = (await cognito.send(new ListUsersCommand({ UserPoolId: h.out.UserPoolId, Filter: `email = "${emailB}"` }))).Users![0]!;
  subB = uB.Attributes!.find((a) => a.Name === "sub")!.Value!;
  await cognito.send(new AdminConfirmSignUpCommand({ UserPoolId: h.out.UserPoolId, Username: uB.Username! }));
  await new Promise((r) => setTimeout(r, 1500));
  // Test credit for B (the free credit is once per email and earlier runs used it).
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${subB}`, SK: "PROFILE" }, UpdateExpression: "SET balanceMicro = :b, #p = :p", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":b": 2_000_000, ":p": "PRO" } }));
  const tB = await login(emailB, pwB);
  const B = (m: string, p: string, b?: unknown) => h.api(m, p, b, tB);

  check("before an invite, B can't open A's workspace project (404)", (await B("GET", `/projects/${pShared}`)).status === 404);
  const inv = await A("POST", `/workspaces/${wsId}/invites`, { email: emailB });
  const token = String(inv.body.link ?? "").split("token=")[1] ?? "";
  check("Scale: A invites B (link returned while email is off)", inv.status === 201 && token.length > 20, { status: inv.status, emailed: inv.body.emailed });
  const wrong = await A("POST", "/invites/accept", { token });
  check("the owner can't accept their own invite", wrong.status === 400 || wrong.status === 403, wrong.body);
  const bogus = await B("POST", "/invites/accept", { token: "x".repeat(32) });
  check("a made-up invite token is refused (404)", bogus.status === 404, bogus.status);
  const acc = await B("POST", "/invites/accept", { token: decodeURIComponent(token) });
  check("B accepts the invitation", acc.status === 200 && acc.body.workspace?.workspaceId === wsId, acc.body);
  const reuse = await B("POST", "/invites/accept", { token: decodeURIComponent(token) });
  check("the invitation can't be used twice", reuse.status === 404, reuse.status);

  const listB = (await B("GET", "/projects")).body.projects ?? [];
  check("B sees the shared project, marked as shared", listB.some((p: { projectId: string; role: string }) => p.projectId === pShared && p.role === "developer"), listB.map((p: { name: string }) => p.name));
  check("B does NOT see A's personal projects", !listB.some((p: { projectId: string }) => p.projectId === pPrivate || p.projectId === pFree));
  check("B: A's personal project → 404", (await B("GET", `/projects/${pPrivate}`)).status === 404);
  const openB = await B("GET", `/projects/${pShared}`);
  check("B opens the shared project", openB.status === 200 && openB.body.files?.["notes.md"] === "AGENCY-SHARED" && openB.body.project?.role === "developer");
  const saveB = await B("PUT", `/projects/${pShared}/files`, { files: { ...openB.body.files, "notes.md": "edited by B" }, baseVersion: openB.body.project.version });
  const afterA = await A("GET", `/projects/${pShared}`);
  check("B's edit is saved to A's project (A sees it)", saveB.status === 200 && afterA.body.files?.["notes.md"] === "edited by B", { status: saveB.status });
  // B runs the agent on A's project: saved to A's project, billed to B.
  const balA0 = (await A("GET", "/me")).body.balanceMicro;
  const tokenA = hx.token;
  hx.token = tB; // the harness talks to the editor socket with this token
  const run = await h.generate(pShared, 'Change the heading text in src/App.jsx to "Edited by the collaborator". Change nothing else.', { timeoutMs: 400_000 });
  hx.token = tokenA;
  const v2 = await A("GET", `/projects/${pShared}`);
  const balA1 = (await A("GET", "/me")).body.balanceMicro;
  check("B's agent task saves into A's project", Boolean(run.done) && String(v2.body.files?.["src/App.jsx"] ?? "").includes("Edited by the collaborator"), { error: run.error, model: run.model });
  check("the task is billed to B, not the owner", balA1 === balA0, { balA0, balA1 });
  check("B can't publish the shared project", (await B("POST", `/projects/${pShared}/publish`, {})).status >= 400);
  check("B (developer) can't change its settings (403)", (await B("PUT", `/projects/${pShared}/settings`, { hideBadge: true })).status === 403);
  check("B can't delete it", (await B("DELETE", `/projects/${pShared}`)).status === 404);
  check("B (developer) can't read its secrets (403)", (await B("GET", `/projects/${pShared}/env`)).status === 403);
  check("B (developer) can't invite others (403)", (await B("POST", `/workspaces/${wsId}/invites`, { email: "x@example.com" })).status === 403);
  check("B can't delete the workspace", (await B("DELETE", `/workspaces/${wsId}`)).status === 404);
  const membersB = await B("GET", `/workspaces/${wsId}/members`);
  check("B sees members but not pending invites", membersB.status === 200 && membersB.body.invites.length === 0 && membersB.body.members.length === 2);

  // A downgrades: collaborators lose access straight away.
  await setPlan(subA, "PRO");
  check("owner downgraded below Scale → B loses access", (await B("GET", `/projects/${pShared}`)).status === 404 && !((await B("GET", "/projects")).body.projects ?? []).some((p: { projectId: string }) => p.projectId === pShared));
  await setPlan(subA, "SCALE");
  check("back on Scale → B has access again", (await B("GET", `/projects/${pShared}`)).status === 200);
  const rm = await A("DELETE", `/workspaces/${wsId}/members/${subB}`);
  check("A removes B → B loses access", rm.status === 200 && (await B("GET", `/projects/${pShared}`)).status === 404);

  // ── Onboarding ──────────────────────────────────────────────────────────
  const uname = `tester${Date.now().toString(36)}`;
  check("username is available", (await B("GET", `/me/username?u=${uname}`)).body.available === true);
  const s1 = await B("PUT", "/me/onboarding", { step: "profile", firstName: "Collab", lastName: "Tester", username: uname });
  const mid = (await B("GET", "/me")).body;
  check("onboarding progress is saved per step (resume point)", s1.status === 200 && mid.onboardingStep === "profile" && mid.username === uname && !mid.onboardedAt, { step: mid.onboardingStep });
  const steal = await A("PUT", "/me/onboarding", { step: "profile", firstName: "A", username: uname });
  check("another account can't take the same username (409)", steal.status === 409, steal.body);
  check("A sees the username as taken", (await A("GET", `/me/username?u=${uname}`)).body.available === false);
  await B("PUT", "/me/onboarding", { step: "heard", heardFrom: "YouTube" });
  await B("PUT", "/me/onboarding", { step: "role", role: "Developer" });
  const done = await B("PUT", "/me/onboarding", { step: "done" });
  const fin = (await B("GET", "/me")).body;
  check("finishing onboarding stores the answers", done.status === 200 && Boolean(fin.onboardedAt) && fin.heardFrom === "YouTube" && fin.role === "Developer" && fin.name === "Collab Tester");
} finally {
  if (subB) {
    process.env.TABLE_NAME = h.out.TableName;
    const { LambdaClient, GetFunctionConfigurationCommand } = await import("@aws-sdk/client-lambda");
    const appEnv = (await new LambdaClient({}).send(new GetFunctionConfigurationCommand({ FunctionName: `codaq-${STACK.replace(/^Codaq/, "").toLowerCase()}-app` }))).Environment?.Variables ?? {};
    for (const k of ["USER_POOL_ID", "BUCKET_NAME", "APPS_BUCKET_NAME", "APPS_DISTRIBUTION_ID", "SECRETS_KEY_ID", "APP_SECRET_ARN"]) if (appEnv[k]) process.env[k] = appEnv[k];
    const { purgeAccount } = await import("../src/lib/deletion.js");
    await purgeAccount(subB, "eval-cleanup").catch((e) => console.warn("cleanup B failed", e));
    await purgeAccount(h.sub, "eval-cleanup").catch((e) => console.warn("cleanup A failed", e));
  }
  await h.teardown();
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
