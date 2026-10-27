/**
 * Live acceptance: workspace roles (owner, admin, developer, viewer). What each role can and
 * can't do on the owner's project, who may hand out which role, and old "editor" records.
 *   STACK=CodaqDev npx tsx eval/workspace-roles.ts
 * Four throwaway accounts (SES simulator). No paid AI calls.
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
  "index.html": '<!doctype html><html><head><meta charset="utf-8"><title>Roles</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
  "src/main.jsx": "import React from 'react';import {createRoot} from 'react-dom/client';import App from './App.jsx';createRoot(document.getElementById('root')).render(<App/>);",
  "src/App.jsx": "export default function App(){return <main><h1>Roles test</h1></main>}",
  "package.json": '{"name":"roles-test","dependencies":{"react":"^18.3.1","react-dom":"^18.3.1"}}',
  "notes.md": "ROLES",
};
const setProfile = (sub: string, set: Record<string, unknown>) =>
  ddb.send(
    new UpdateCommand({
      TableName: h.out.TableName,
      Key: { PK: `USER#${sub}`, SK: "PROFILE" },
      UpdateExpression: `SET ${Object.keys(set).map((k, i) => `#k${i} = :v${i}`).join(", ")}`,
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeNames: Object.fromEntries(Object.keys(set).map((k, i) => [`#k${i}`, k])),
      ExpressionAttributeValues: Object.fromEntries(Object.values(set).map((v, i) => [`:v${i}`, v])),
    }),
  );
function login(email: string, password: string): Promise<string> {
  const user = new CognitoUser({ Username: email, Pool: new CognitoUserPool({ UserPoolId: h.out.UserPoolId!, ClientId: h.out.UserPoolClientId! }) });
  return new Promise((resolve, reject) => user.authenticateUser(new AuthenticationDetails({ Username: email, Password: password }), { onSuccess: (s) => resolve(s.getIdToken().getJwtToken()), onFailure: reject }));
}

const subs: string[] = [];
// Accounts are unique per canonical email (the +label is ignored), so each member uses a
// different SES-simulator mailbox. Invites to these are really sent (simulated), never delivered.
async function newUser(label: string, mailbox: "ooto" | "suppressionlist" | "bounce") {
  const email = `${mailbox}+${label}${Date.now().toString(36)}@simulator.amazonses.com`;
  const password = "Roles-Passw0rd-1";
  await hx.resetSignupCounters();
  const r = await h.api("POST", "/auth/signup", { email, password, name: label }, "");
  if (r.status !== 200) throw new Error(`signup ${label}: ${JSON.stringify(r.body)}`);
  const u = (await cognito.send(new ListUsersCommand({ UserPoolId: h.out.UserPoolId, Filter: `email = "${email}"` }))).Users![0]!;
  const sub = u.Attributes!.find((a) => a.Name === "sub")!.Value!;
  subs.push(sub);
  await cognito.send(new AdminConfirmSignUpCommand({ UserPoolId: h.out.UserPoolId, Username: u.Username! }));
  await new Promise((r) => setTimeout(r, 1500));
  await setProfile(sub, { balanceMicro: 1_000_000, plan: "PRO" });
  const token = await login(email, password);
  return { sub, email, call: (m: string, p: string, b?: unknown) => h.api(m, p, b, token), token };
}

try {
  await h.setup(2_000_000);
  const subA = h.sub;
  const A = (m: string, p: string, b?: unknown) => h.api(m, p, b);
  await setProfile(subA, { plan: "SCALE" });

  const ws = await A("POST", "/workspaces", { name: "Roles team" });
  const wsId = ws.body.workspace?.workspaceId as string;
  const pid = await h.createProject("Team app", APP);
  await A("PUT", `/projects/${pid}/settings`, { workspaceId: wsId });
  await A("PUT", `/projects/${pid}/env`, { vars: { API_KEY: "owner-secret-123" } });
  check("owner set up a workspace with a project and a secret key", ws.status === 201 && Boolean(wsId));

  const admin = await newUser("admin", "ooto");
  const dev = await newUser("dev", "suppressionlist");
  // Simulator bounces don't count against the sending reputation.
  const viewer = await newUser("viewer", "bounce");
  const join = async (u: Awaited<ReturnType<typeof newUser>>, role: string) => {
    const inv = await A("POST", `/workspaces/${wsId}/invites`, { email: u.email, role });
    const token = decodeURIComponent(String(inv.body.link ?? "").split("token=")[1] ?? "");
    const preview = await u.call("POST", "/invites/preview", { token });
    const acc = await u.call("POST", "/invites/accept", { token });
    return { inv, preview, acc };
  };
  const ja = await join(admin, "admin");
  check("invite as Admin: the invitation says Admin, accepting makes them Admin", ja.inv.status === 201 && ja.inv.body.role === "admin" && ja.preview.body.role === "admin" && ja.acc.body.workspace?.role === "admin", { inv: ja.inv.body.role, preview: ja.preview.body.role, acc: ja.acc.body });
  const jd = await join(dev, "developer");
  check("invite as Developer works", jd.acc.status === 200 && jd.acc.body.workspace?.role === "developer", jd.acc.body);
  const jv = await join(viewer, "viewer");
  check("invite as Viewer works", jv.acc.status === 200 && jv.acc.body.workspace?.role === "viewer", jv.acc.body);
  const noRole = await A("POST", `/workspaces/${wsId}/invites`, { email: "norole@example.com" });
  check("an invite without a role defaults to Developer", noRole.status === 201 && noRole.body.role === "developer", noRole.body);
  const badRole = await A("POST", `/workspaces/${wsId}/invites`, { email: "bad@example.com", role: "owner" });
  check("nobody can be invited as Owner (400)", badRole.status === 400, badRole.status);

  const members = await A("GET", `/workspaces/${wsId}/members`);
  const roleOf = (sub: string) => members.body.members?.find((m: { sub: string }) => m.sub === sub)?.role;
  check("members list shows each role", roleOf(subA) === "owner" && roleOf(admin.sub) === "admin" && roleOf(dev.sub) === "developer" && roleOf(viewer.sub) === "viewer", members.body.members);
  check("seat limit comes from the owner's plan (Scale: 5)", members.body.limits?.seats === 5, members.body.limits);

  // ── Viewer: read only ─────────────────────────────────────────────────
  const vOpen = await viewer.call("GET", `/projects/${pid}`);
  check("Viewer opens the project, marked viewer", vOpen.status === 200 && vOpen.body.project?.role === "viewer" && vOpen.body.files?.["notes.md"] === "ROLES");
  check("Viewer sees it in their project list as viewer", ((await viewer.call("GET", "/projects")).body.projects ?? []).some((p: { projectId: string; role: string }) => p.projectId === pid && p.role === "viewer"));
  const vSave = await viewer.call("PUT", `/projects/${pid}/files`, { files: { ...APP, "notes.md": "viewer edit" }, baseVersion: vOpen.body.project.version });
  check("Viewer can't save files (403)", vSave.status === 403 && vSave.body.error === "ROLE_FORBIDDEN", vSave.body);
  check("Viewer can't restore a version (403)", (await viewer.call("POST", `/projects/${pid}/restore/1`)).status === 403);
  check("Viewer can't run the paid project check (403)", (await viewer.call("POST", `/projects/${pid}/diagnose`, {})).status === 403);
  check("Viewer can't read secret keys (403)", (await viewer.call("GET", `/projects/${pid}/env`)).status === 403);
  check("Viewer can't start a run (403)", (await viewer.call("GET", `/projects/${pid}/runs`)).status === 403);
  const tokenA = hx.token;
  hx.token = viewer.token;
  const vRun = await h.generate(pid, "Change the heading to Viewer", { timeoutMs: 60_000 });
  hx.token = tokenA;
  check("Viewer can't use the AI agent (ROLE_FORBIDDEN)", vRun.error?.code === "ROLE_FORBIDDEN", vRun.error);
  const vMembers = await viewer.call("GET", `/workspaces/${wsId}/members`);
  check("Viewer sees members but no pending invitations", vMembers.status === 200 && vMembers.body.invites.length === 0 && vMembers.body.members.length === 4);

  // ── Developer: builds, nothing else ───────────────────────────────────
  const dOpen = await dev.call("GET", `/projects/${pid}`);
  const dSave = await dev.call("PUT", `/projects/${pid}/files`, { files: { ...APP, "notes.md": "dev edit" }, baseVersion: dOpen.body.project.version });
  check("Developer saves files into the owner's project", dSave.status === 200 && (await A("GET", `/projects/${pid}`)).body.files?.["notes.md"] === "dev edit", dSave.body);
  check("Developer can't read secret keys (403)", (await dev.call("GET", `/projects/${pid}/env`)).status === 403);
  check("Developer can't publish (403)", (await dev.call("POST", `/projects/${pid}/publish`, {})).status === 403);
  check("Developer can't change settings (403)", (await dev.call("PUT", `/projects/${pid}/settings`, { rules: "x" })).status === 403);
  check("Developer can't invite (403)", (await dev.call("POST", `/workspaces/${wsId}/invites`, { email: "x@example.com" })).status === 403);
  check("Developer can't delete the project", (await dev.call("DELETE", `/projects/${pid}`)).status === 404);

  // ── Admin: team and live app, not deleting ────────────────────────────
  const aEnv = await admin.call("GET", `/projects/${pid}/env`);
  check("Admin sees the secret keys (masked)", aEnv.status === 200 && aEnv.body.vars?.some((v: { key: string; set: boolean; preview?: string }) => v.key === "API_KEY" && v.set && !String(v.preview).includes("owner-secret-123")), aEnv.body);
  const aEnvSet = await admin.call("PUT", `/projects/${pid}/env`, { vars: { SECOND_KEY: "admin-set" } });
  check("Admin can add a secret key to the owner's project", aEnvSet.status === 200 && aEnvSet.body.keys?.includes("SECOND_KEY") && aEnvSet.body.keys?.includes("API_KEY"), aEnvSet.body);
  check("Admin can change project rules", (await admin.call("PUT", `/projects/${pid}/settings`, { rules: "Use our brand colours." })).status === 200);
  check("Admin can't move the project to another workspace (403)", (await admin.call("PUT", `/projects/${pid}/settings`, { workspaceId: "personal" })).status === 403);
  const aPub = await admin.call("POST", `/projects/${pid}/publish`, {});
  const live = aPub.body.url ? await (await fetch(`${aPub.body.url}?v=${Date.now()}`)).text() : "";
  check("Admin publishes the owner's app (it goes live)", aPub.status === 200 && live.includes("root"), { status: aPub.status, err: aPub.body.message });
  check("the published app belongs to the owner", Boolean((await A("GET", `/projects/${pid}`)).body.project?.publishedUrl));
  const aUnpub = await admin.call("DELETE", `/projects/${pid}/publish`);
  check("Admin can unpublish it", aUnpub.status === 200, aUnpub.body);
  check("Admin can rename the workspace", (await admin.call("PUT", `/workspaces/${wsId}`, { name: "Roles team 2" })).status === 200);
  const aInvDev = await admin.call("POST", `/workspaces/${wsId}/invites`, { email: "newdev@example.com", role: "developer" });
  check("Admin can invite a developer", aInvDev.status === 201, aInvDev.body);
  if (aInvDev.body.inviteId) check("Admin can withdraw that invitation", (await admin.call("DELETE", `/workspaces/${wsId}/invites/${aInvDev.body.inviteId}`)).status === 200);
  const aInvAdmin = await admin.call("POST", `/workspaces/${wsId}/invites`, { email: "newadmin@example.com", role: "admin" });
  check("Admin can't invite another admin (403)", aInvAdmin.status === 403, aInvAdmin.body);
  check("Admin sees pending invitations", ((await admin.call("GET", `/workspaces/${wsId}/members`)).body.invites ?? []).length >= 1);
  const toViewer = await admin.call("PUT", `/workspaces/${wsId}`, { member: dev.sub, role: "viewer" });
  check("Admin changes the developer to viewer", toViewer.status === 200 && (await dev.call("GET", `/projects/${pid}`)).body.project?.role === "viewer", toViewer.body);
  check("…and the change takes effect at once (save refused)", (await dev.call("PUT", `/projects/${pid}/files`, { files: APP })).status === 403);
  check("Admin changes them back to developer", (await admin.call("PUT", `/workspaces/${wsId}`, { member: dev.sub, role: "developer" })).status === 200);
  check("Admin can't make someone an admin (403)", (await admin.call("PUT", `/workspaces/${wsId}`, { member: viewer.sub, role: "admin" })).status === 403);
  check("Admin can't change their own role (400)", (await admin.call("PUT", `/workspaces/${wsId}`, { member: admin.sub, role: "developer" })).status === 400);
  check("Admin can't change the owner's role", (await admin.call("PUT", `/workspaces/${wsId}`, { member: subA, role: "viewer" })).status === 400);
  check("Admin can't delete the project", (await admin.call("DELETE", `/projects/${pid}`)).status === 404);
  check("Admin can't delete the workspace", (await admin.call("DELETE", `/workspaces/${wsId}`)).status === 404);
  check("Admin can't see the owner's billing (their own /me is theirs)", (await admin.call("GET", "/me")).body.sub !== subA);

  // ── Owner hands out and takes back admin ──────────────────────────────
  const demote = await A("PUT", `/workspaces/${wsId}`, { member: admin.sub, role: "developer" });
  check("Owner changes the admin to developer", demote.status === 200, demote.body);
  check("…they lose the secret keys at once (403)", (await admin.call("GET", `/projects/${pid}/env`)).status === 403);
  check("…and can't remove people any more (403)", (await admin.call("DELETE", `/workspaces/${wsId}/members/${viewer.sub}`)).status === 403);
  const promote = await A("PUT", `/workspaces/${wsId}`, { member: viewer.sub, role: "admin" });
  check("Owner can make the viewer an admin", promote.status === 200 && (await viewer.call("GET", `/projects/${pid}/env`)).status === 200, promote.body);
  check("the new admin can remove a developer", (await viewer.call("DELETE", `/workspaces/${wsId}/members/${dev.sub}`)).status === 200 && (await dev.call("GET", `/projects/${pid}`)).status === 404);

  // ── Old records ───────────────────────────────────────────────────────
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `WORKSPACE#${wsId}`, SK: `MEMBER#${admin.sub}` }, UpdateExpression: "SET #r = :r", ExpressionAttributeNames: { "#r": "role" }, ExpressionAttributeValues: { ":r": "editor" } }));
  const legacy = await admin.call("GET", `/projects/${pid}`);
  check("an old \"editor\" membership works as Developer", legacy.status === 200 && legacy.body.project?.role === "developer", legacy.body.project?.role);
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `WORKSPACE#${wsId}`, SK: `MEMBER#${admin.sub}` }, UpdateExpression: "SET #r = :r", ExpressionAttributeNames: { "#r": "role" }, ExpressionAttributeValues: { ":r": "owner" } }));
  const forged = await admin.call("GET", `/projects/${pid}/env`);
  check("a member record claiming \"owner\" gets no owner rights", forged.status === 403 && (await admin.call("DELETE", `/workspaces/${wsId}`)).status === 404, forged.status);

  // ── Downgrade: everyone loses access ──────────────────────────────────
  await setProfile(subA, { plan: "PRO" });
  check("owner below Scale → every member loses access", (await viewer.call("GET", `/projects/${pid}`)).status === 404 && (await admin.call("GET", `/projects/${pid}`)).status === 404);
} finally {
  if (subs.length) {
    process.env.TABLE_NAME = h.out.TableName;
    const { LambdaClient, GetFunctionConfigurationCommand } = await import("@aws-sdk/client-lambda");
    const appEnv = (await new LambdaClient({}).send(new GetFunctionConfigurationCommand({ FunctionName: `codaq-${STACK.replace(/^Codaq/, "").toLowerCase()}-app` }))).Environment?.Variables ?? {};
    for (const k of ["USER_POOL_ID", "BUCKET_NAME", "APPS_BUCKET_NAME", "APPS_DISTRIBUTION_ID", "SECRETS_KEY_ID", "APP_SECRET_ARN"]) if (appEnv[k]) process.env[k] = appEnv[k];
    const { purgeAccount } = await import("../src/lib/deletion.js");
    for (const s of subs) await purgeAccount(s, "eval-cleanup").catch((e) => console.warn("cleanup failed", e));
    await purgeAccount(h.sub, "eval-cleanup").catch((e) => console.warn("cleanup owner failed", e));
  }
  await h.teardown();
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
