/**
 * Live acceptance: 14-day account deletion, restore, re-registration with the same email, and
 * isolation between the old (A) and new (B) account.
 *   STACK=CodaqDev npx tsx eval/account-lifecycle.ts
 * SES-simulator addresses only, shared test lock, no model calls; deletes everything it creates.
 */
import { AdminConfirmSignUpCommand, AdminGetUserCommand, CognitoIdentityProviderClient, ListUsersCommand } from "@aws-sdk/client-cognito-identity-provider";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { GetCommand, DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { AuthenticationDetails, CognitoUser, CognitoUserPool } from "amazon-cognito-identity-js";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const cognito = new CognitoIdentityProviderClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3 = new S3Client({});
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 200)}`}`);
  if (!ok) fail.push(name);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const h = new Harness(STACK);
const hx = h as unknown as { email: string; password: string; resetSignupCounters(): Promise<void> };

function login(email: string, password: string): Promise<string> {
  const user = new CognitoUser({ Username: email, Pool: new CognitoUserPool({ UserPoolId: h.out.UserPoolId!, ClientId: h.out.UserPoolClientId! }) });
  return new Promise((resolve, reject) =>
    user.authenticateUser(new AuthenticationDetails({ Username: email, Password: password }), { onSuccess: (s) => resolve(s.getIdToken().getJwtToken()), onFailure: reject }),
  );
}
function wsOpens(token: string): Promise<boolean> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${h.out.WsUrl}?token=${encodeURIComponent(token)}`);
    const t = setTimeout(() => (ws.close(), resolve(false)), 10_000);
    ws.onopen = () => (clearTimeout(t), ws.close(), resolve(true));
    ws.onerror = () => (clearTimeout(t), resolve(false));
  });
}
const profile = async (sub: string) => (await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `USER#${sub}`, SK: "PROFILE" }, ConsistentRead: true }))).Item;

let subB = "";
try {
  await h.setup(1_000_000);
  // Run the restore/close functions with the deployed App Lambda's own configuration.
  const { LambdaClient, GetFunctionConfigurationCommand } = await import("@aws-sdk/client-lambda");
  const stage = STACK.replace(/^Codaq/, "").toLowerCase();
  const appEnv = (await new LambdaClient({}).send(new GetFunctionConfigurationCommand({ FunctionName: `codaq-${stage}-app` }))).Environment?.Variables ?? {};
  for (const k of ["TABLE_NAME", "USER_POOL_ID", "BUCKET_NAME", "APPS_BUCKET_NAME", "APPS_DISTRIBUTION_ID", "SECRETS_KEY_ID", "APP_SECRET_ARN", "STAGE"]) if (appEnv[k]) process.env[k] = appEnv[k];
  const email = hx.email;
  const subA = h.sub;
  const tokenA = (h as unknown as { token: string }).token;

  // A has data: a project with files and history, a support ticket.
  const projectA = await h.createProject("Account A secret project", { "index.html": "<h1>A's private app</h1>", "notes.md": "A-ONLY-SECRET" });
  const ticket = await h.api("POST", "/support/tickets", { subject: "A's private ticket", body: "This belongs to account A only.", category: "other", priority: "low" });
  const ticketA = ticket.body.ticket?.id as string;
  check("account A has a project and a support ticket", Boolean(projectA && ticketA), { projectA, ticketA });

  // ── Close A ─────────────────────────────────────────────────────────────
  const wrong = await h.api("DELETE", "/me", { confirmEmail: "someone@else.com" });
  check("closing needs the account email typed exactly", wrong.status === 400 && wrong.body.error === "CONFIRMATION_MISMATCH", wrong.body);
  const del = await h.api("DELETE", "/me", { confirmEmail: email });
  const days = (Date.parse(del.body.purgeAfter) - Date.now()) / 86_400_000;
  check("DELETE /me closes the account with a 14-day window", del.status === 200 && days > 13.9 && days < 14.1, del.body);

  // A's still-valid token is refused everywhere; the editor socket won't open.
  for (const [m, p] of [["GET", "/projects"], ["GET", `/projects/${projectA}`], ["GET", "/me/ledger"], ["GET", "/support/tickets"], ["GET", "/integrations"]] as const) {
    const r = await h.api(m, p, undefined, tokenA);
    check(`closed account: ${m} ${p} refused (403 ACCOUNT_CLOSED)`, r.status === 403 && r.body.error === "ACCOUNT_CLOSED", { status: r.status, error: r.body.error });
  }
  const meA = await h.api("GET", "/me", undefined, tokenA);
  check("closed account: GET /me still reports the state", meA.status === 200 && meA.body.status === "PENDING_DELETION" && Boolean(meA.body.purgeAfter), { status: meA.body.status });
  check("closed account: editor WebSocket refused", !(await wsOpens(tokenA)));
  const relogin = await login(email, hx.password).then(() => "signed in", (e: Error) => e.name || e.message);
  check("closed account: can't sign in again", relogin !== "signed in", relogin);
  const userA = await cognito.send(new AdminGetUserCommand({ UserPoolId: h.out.UserPoolId, Username: subA }));
  check("closed account: sign-in disabled and email released", userA.Enabled === false && (userA.UserAttributes?.find((a) => a.Name === "email")?.Value ?? "").startsWith("deleted+"), { enabled: userA.Enabled });
  check("closed account: data is kept for the restore window", Boolean(await profile(subA)) && (await h.api("GET", "/projects", undefined, tokenA)).status === 403);

  // ── Re-registering with the same email warns first ─────────────────────
  await hx.resetSignupCounters();
  const warn = await h.api("POST", "/auth/signup", { email, password: hx.password, name: "B" }, "");
  check("sign-up with a recently closed email is stopped with a warning (409 RECENTLY_DELETED)", warn.status === 409 && warn.body.error === "RECENTLY_DELETED" && Boolean(warn.body.details?.purgeAfter), warn.body);
  check("no new sign-in was created by the warning", ((await cognito.send(new ListUsersCommand({ UserPoolId: h.out.UserPoolId, Filter: `email = "${email}"` }))).Users ?? []).length === 0);

  // ── Support restores A ──────────────────────────────────────────────────
  const { restoreAccount, requestAccountDeletion } = await import("../src/lib/deletion.js");
  await restoreAccount(subA, "eval-staff");
  const tokenA2 = await login(email, hx.password).catch(() => "");
  const projectsA2 = tokenA2 ? await h.api("GET", "/projects", undefined, tokenA2) : { status: 0, body: {} as Record<string, any> };
  check("restore: A signs in again with the old password and sees its project", projectsA2.status === 200 && projectsA2.body.projects?.some((p: { projectId: string }) => p.projectId === projectA), { status: projectsA2.status });
  check("restore: account is ACTIVE again", (await profile(subA))?.status === "ACTIVE");

  // Close again, then start over as B.
  await requestAccountDeletion(subA, subA);
  await hx.resetSignupCounters();
  const signB = await h.api("POST", "/auth/signup", { email, password: hx.password, name: "Account B", replaceDeleted: true }, "");
  check("choosing to start over: sign-up accepted", signB.status === 200, signB.body);
  check("before B is verified, A is untouched (still restorable)", (await profile(subA))?.status === "PENDING_DELETION" && !(await profile(subA))?.supersededBy);
  const userB = (await cognito.send(new ListUsersCommand({ UserPoolId: h.out.UserPoolId, Filter: `email = "${email}"` }))).Users?.[0];
  subB = userB?.Attributes?.find((a) => a.Name === "sub")?.Value ?? "";
  check("B is a different identity than A", Boolean(subB) && subB !== subA, { subA, subB });
  await cognito.send(new AdminConfirmSignUpCommand({ UserPoolId: h.out.UserPoolId, Username: userB!.Username! }));
  await sleep(2000);

  // ── Isolation: B sees nothing of A ──────────────────────────────────────
  const tokenB = await login(email, hx.password);
  const meB = await h.api("GET", "/me", undefined, tokenB);
  check("B signs in with the same email and gets its own account", meB.status === 200 && meB.body.sub === subB && meB.body.status === "ACTIVE", { sub: meB.body.sub });
  const listB = await h.api("GET", "/projects", undefined, tokenB);
  check("B: project list is empty (none of A's projects)", listB.status === 200 && (listB.body.projects ?? []).length === 0, listB.body.projects?.map((p: { name: string }) => p.name));
  for (const p of [`/projects/${projectA}`, `/projects/${projectA}/generations`]) {
    const r = await h.api("GET", p, undefined, tokenB);
    check(`B: GET ${p.replace(projectA, "<A's project>")} → 404`, r.status === 404, r.status);
  }
  const put = await h.api("PUT", `/projects/${projectA}/files`, { files: { "x.txt": "B" } }, tokenB);
  check("B: can't write A's project (404)", put.status === 404, put.status);
  const delP = await h.api("DELETE", `/projects/${projectA}`, undefined, tokenB);
  check("B: can't delete A's project (404)", delP.status === 404, delP.status);
  const ticketsB = await h.api("GET", "/support/tickets", undefined, tokenB);
  check("B: no support tickets (none of A's)", ticketsB.status === 200 && (ticketsB.body.tickets ?? []).length === 0, ticketsB.body.tickets?.length);
  const tA = await h.api("GET", `/support/tickets/${ticketA}`, undefined, tokenB);
  check("B: can't open A's ticket (404)", tA.status === 404, tA.status);
  const ledgerB = await h.api("GET", "/me/ledger", undefined, tokenB);
  check("B: ledger has only B's own entries", ledgerB.status === 200 && (ledgerB.body.entries ?? []).length <= 1, ledgerB.body.entries?.map((e: { kind: string }) => e.kind));
  const blob = JSON.stringify([meB.body, listB.body, ticketsB.body, ledgerB.body]);
  check("B: no response contains A's id or data", !blob.includes(subA) && !blob.includes("A-ONLY-SECRET") && !blob.includes("secret project"));

  // ── A is permanently deleted as soon as B is verified ──────────────────
  let gone = false;
  for (let i = 0; i < 40 && !gone; i++) {
    await sleep(3000);
    gone = !(await profile(subA));
  }
  check("A's profile is permanently deleted after B was verified", gone);
  const userGone = await cognito.send(new AdminGetUserCommand({ UserPoolId: h.out.UserPoolId, Username: subA })).then(() => false, () => true);
  check("A's sign-in is deleted", userGone);
  const projItems = await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `PROJECT#${projectA}` } }));
  check("A's project history and records are deleted", (projItems.Count ?? 0) === 0, projItems.Count);
  const files = await s3.send(new ListObjectsV2Command({ Bucket: process.env.BUCKET_NAME!, Prefix: `projects/${subA}/` }));
  check("A's files are deleted", (files.KeyCount ?? 0) === 0, files.KeyCount);
  const ticketItems = await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `TICKET#${ticketA}` } }));
  check("A's support ticket is deleted", (ticketItems.Count ?? 0) === 0, ticketItems.Count);
  const owner = (await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `EMAILOWNER#success@simulator.amazonses.com`, SK: "OWNER" } }))).Item;
  check("the email now belongs to B only", owner?.sub === subB, owner?.sub);
  check("B still works after A's purge", (await h.api("GET", "/projects", undefined, tokenB)).status === 200);
} finally {
  if (subB) {
    const { purgeAccount } = await import("../src/lib/deletion.js");
    await purgeAccount(subB, "eval-cleanup").catch((e) => console.warn("cleanup B failed", e));
  }
  await h.teardown();
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
