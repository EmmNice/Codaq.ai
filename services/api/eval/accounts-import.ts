/**
 * Live acceptance for: one account per email, profile name update, GitHub/GitLab import and
 * the agent's project-status block.
 *   STACK=CodaqDev npx tsx eval/accounts-import.ts
 *
 * Uses SES mailbox-simulator addresses only (success+…@simulator.amazonses.com all share ONE
 * canonical email), takes the shared test-account lock, makes no model calls and deletes every
 * account it creates.
 */
import {
  AdminConfirmSignUpCommand,
  AdminDeleteUserCommand,
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
  UpdateUserAttributesCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { AuthenticationDetails, CognitoUser, CognitoUserPool } from "amazon-cognito-identity-js";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const cognito = new CognitoIdentityProviderClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const CANONICAL = "success@simulator.amazonses.com";
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 220)}`}`);
  if (!ok) fail.push(name);
};

const h = new Harness(STACK);
const hx = h as unknown as { resetSignupCounters(): Promise<void>; cleanupOwnAccount(): Promise<void> };
const created: string[] = [];

async function usersFor(email: string) {
  return (await cognito.send(new ListUsersCommand({ UserPoolId: h.out.UserPoolId, Filter: `email = "${email}"` }))).Users ?? [];
}
async function profilesForCanonical() {
  const r = await ddb.send(new QueryCommand({ TableName: h.out.TableName, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :e", ExpressionAttributeValues: { ":e": `EMAIL#${CANONICAL}` } }));
  return (r.Items ?? []).filter((i) => i.SK === "PROFILE");
}
function login(email: string, password: string): Promise<{ id: string; access: string }> {
  const user = new CognitoUser({ Username: email, Pool: new CognitoUserPool({ UserPoolId: h.out.UserPoolId!, ClientId: h.out.UserPoolClientId! }) });
  return new Promise((resolve, reject) =>
    user.authenticateUser(new AuthenticationDetails({ Username: email, Password: password }), {
      onSuccess: (s) => resolve({ id: s.getIdToken().getJwtToken(), access: s.getAccessToken().getJwtToken() }),
      onFailure: reject,
    }),
  );
}
/** Resets only the per-IP sign-up rate counters (NOT the pending-email hold under test). */
async function resetIpRate() {
  const ip = (await (await fetch("https://checkip.amazonaws.com")).text()).trim();
  for (const Key of [
    { PK: `RATE#SIGNUP_IP#${ip}`, SK: String(Math.floor(Date.now() / 3_600_000)) },
    { PK: `RATE#SIGNUP_BLOCKED#${ip}`, SK: String(Math.floor(Date.now() / 86_400_000)) },
  ])
    await ddb.send(new DeleteCommand({ TableName: h.out.TableName, Key }));
}
const signup = async (email: string, password: string) => {
  await resetIpRate();
  return h.api("POST", "/auth/signup", { email, password, name: "Uniq" }, "");
};

try {
  await h.setup(1_000_000);
  const me0 = await h.api("GET", "/me");
  check("test account A exists (signed up + confirmed)", me0.status === 200, { email: me0.body.email });

  // ── 1. A variant of an existing account's email is refused ─────────────────────────────
  const variant = `Success+Variant${Date.now().toString(36)}@Simulator.AmazonSES.com`;
  const v = await h.api("POST", "/auth/signup", { email: variant, password: "Variant-Passw0rd", name: "x" }, "");
  check("sign-up with a variant of an existing email is refused (409 EMAIL_EXISTS)", v.status === 409 && v.body.error === "EMAIL_EXISTS", v.body);
  check("no Cognito user was created for the variant", (await usersFor(variant.toLowerCase())).length === 0);

  // ── 2. Profile name update ─────────────────────────────────────────────────────────────
  const put = await h.api("PUT", "/me", { name: "Renamed Tester" });
  const me1 = await h.api("GET", "/me");
  check("PUT /me updates the display name", put.status === 200 && me1.body.name === "Renamed Tester", { put: put.status, name: me1.body.name });
  check("GET /me returns createdAt", typeof me1.body.createdAt === "string", me1.body.createdAt);
  const bad = await h.api("PUT", "/me", { name: "" });
  check("an empty name is rejected (400)", bad.status === 400, bad.status);

  // ── 3. Import ──────────────────────────────────────────────────────────────────────────
  const gh = await h.api("POST", "/import/git", { provider: "github", repo: "https://github.com/jonschlinkert/is-number" });
  check("public GitHub repo imports (201)", gh.status === 201 && gh.body.imported > 0, { status: gh.status, imported: gh.body.imported, skipped: gh.body.skippedSummary, err: gh.body.message });
  if (gh.status === 201) {
    const p = await h.project(gh.body.project.projectId);
    const paths = Object.keys(p.files);
    check("imported files include package.json and index.js at the root", paths.includes("package.json") && paths.includes("index.js"), paths.slice(0, 12));
    check("no dependency / VCS folders were imported", !paths.some((x) => /(^|\/)(node_modules|\.git)\//.test(x)));
    check("project is at version 1 after import", p.version === 1, p.version);
  }
  const ghBranch = await h.api("POST", "/import/git", { provider: "github", repo: "octocat/Hello-World", ref: "master" });
  check("import with an explicit branch works", ghBranch.status === 201, { status: ghBranch.status, err: ghBranch.body.message });

  const gl = await h.api("POST", "/import/git", { provider: "gitlab", repo: "https://gitlab.com/gitlab-examples/nodejs" });
  check("public GitLab repo imports (201)", gl.status === 201 && gl.body.imported > 0, { status: gl.status, imported: gl.body.imported, err: gl.body.message });

  const missing = await h.api("POST", "/import/git", { provider: "github", repo: "codaq-nonexistent-org-xyz/definitely-not-a-repo" });
  check("a missing repo returns 404 REPO_NOT_FOUND with a helpful message", missing.status === 404 && missing.body.error === "REPO_NOT_FOUND", missing.body);
  const ssrf = await h.api("POST", "/import/git", { provider: "github", repo: "https://evil.example.com/a/b" });
  check("a non-GitHub/GitLab URL is refused (400 INVALID_REPO)", ssrf.status === 400 && ssrf.body.error === "INVALID_REPO", ssrf.body);
  const list = await h.api("GET", "/import/git/github/repos");
  check("listing repos without a connected account → 400 NOT_CONNECTED", list.status === 400 && list.body.error === "NOT_CONNECTED", list.body);
  const junk = await h.api("PUT", "/integrations/github", { token: "ghp_definitelynotavalidtoken000000" });
  check("connecting GitHub with an invalid token → 400 TOKEN_REJECTED", junk.status === 400 && junk.body.error === "TOKEN_REJECTED", junk.body);
  const deployGit = await h.api("POST", `/projects/${gh.body.project?.projectId ?? "x"}/deploy/github`, { html: "" });
  check("GitHub is not accepted as a deploy target (404)", deployGit.status === 404, deployGit.status);
  const integ = await h.api("GET", "/integrations");
  check("GET /integrations lists GitHub and GitLab as available", ["github", "gitlab"].every((id) => integ.body.available?.some((a: { id: string }) => a.id === id)), integ.body.available);

  // ── 4. Agent status block, from the deployed table, for the imported project ───────────
  if (gh.status === 201) {
    process.env.TABLE_NAME = h.out.TableName;
    const { deploymentStatusBlock } = await import("../src/agent/deployment-status.js");
    const proj = (await h.api("GET", `/projects/${gh.body.project.projectId}`)).body;
    const block = await deploymentStatusBlock(h.sub, gh.body.project.projectId, proj.project, proj.files);
    console.log(block.split("\n").map((l: string) => `      | ${l}`).join("\n"));
    check("status block says the project isn't published", /Codaq hosting: not published/.test(block));
    check("status block says no custom domain", /Custom domain: NOT connected/.test(block));
    check("status block reports the import source", /Imported from GitHub jonschlinkert\/is-number/.test(block));
    check("status block gives a readiness verdict and the any-cloud options", /Production readiness:/.test(block) && /ANY other cloud/.test(block));
  }

  // ── 5. Two variants signed up before either was verified ──────────────────────────────
  await hx.cleanupOwnAccount(); // removes A; its EMAILOWNER record is left behind on purpose (self-heal path)
  check("account A removed; no profile left for the canonical email", (await profilesForCanonical()).length === 0);
  const pw = "Uniq-Passw0rd-1";
  const v1 = `success+uniq1${Date.now().toString(36)}@simulator.amazonses.com`;
  const v2 = `success+uniq2${Date.now().toString(36)}@simulator.amazonses.com`;
  created.push(v1, v2);
  const s1 = await signup(v1, pw);
  check("first variant signs up (200, awaiting verification)", s1.status === 200, s1.body);
  const s2 = await signup(v2, pw);
  check("second variant is refused while the first is pending (409)", s2.status === 409 && s2.body.error === "EMAIL_EXISTS", s2.body);
  const s1b = await signup(v1, pw);
  check("the same address can sign up again (code resent, 200)", s1b.status === 200, s1b.body);

  // Simulate the first sign-up's 24h hold expiring: the other variant may now register…
  await ddb.send(new DeleteCommand({ TableName: h.out.TableName, Key: { PK: `PENDING#${CANONICAL}`, SK: "SIGNUP" } }));
  const s2b = await signup(v2, pw);
  check("after the hold expires the other variant can register (200)", s2b.status === 200, s2b.body);
  const u2 = (await usersFor(v2))[0]!;
  await cognito.send(new AdminConfirmSignUpCommand({ UserPoolId: h.out.UserPoolId, Username: u2.Username! }));
  await new Promise((r) => setTimeout(r, 1500));
  const afterV2 = await profilesForCanonical();
  check("confirming it creates exactly one profile (stale owner record from A self-healed)", afterV2.length === 1, afterV2.map((p) => p.email));

  // …but then confirming the FIRST variant too must not create a second account.
  const u1 = (await usersFor(v1))[0]!;
  const c1 = await cognito.send(new AdminConfirmSignUpCommand({ UserPoolId: h.out.UserPoolId, Username: u1.Username! })).then(
    () => "confirmed",
    (e: Error) => e.message,
  );
  await new Promise((r) => setTimeout(r, 1500));
  check("confirming the first variant is refused by PostConfirmation", /already exists/i.test(c1), c1);
  check("the refused duplicate Cognito user was deleted", (await usersFor(v1)).length === 0);
  const afterV1 = await profilesForCanonical();
  check("still exactly one profile for this email", afterV1.length === 1 && afterV1[0]!.email === v2, afterV1.map((p) => p.email));

  // ── 6. The email can't be changed by the user ─────────────────────────────────────────
  const tok = await login(v2, pw);
  const change = await cognito
    .send(new UpdateUserAttributesCommand({ AccessToken: tok.access, UserAttributes: [{ Name: "email", Value: `success+changed${Date.now().toString(36)}@simulator.amazonses.com` }] }))
    .then(
      () => "accepted",
      (e: Error) => `${(e as { name?: string }).name}: ${e.message}`,
    );
  const attrs = (await cognito.send(new AdminGetUserCommand({ UserPoolId: h.out.UserPoolId, Username: u2.Username! }))).UserAttributes ?? [];
  const emailNow = attrs.find((a) => a.Name === "email")?.Value;
  check("UpdateUserAttributes(email) is refused", change !== "accepted", change);
  check("the account's email is unchanged", emailNow === v2, emailNow);
  const nameChange = await cognito
    .send(new UpdateUserAttributesCommand({ AccessToken: tok.access, UserAttributes: [{ Name: "name", Value: "Still Allowed" }] }))
    .then(() => "accepted", (e: Error) => e.message);
  check("other attributes (name) can still be updated", nameChange === "accepted", nameChange);
} finally {
  for (const email of created) {
    for (const u of await usersFor(email).catch(() => [])) {
      const sub = u.Attributes?.find((a) => a.Name === "sub")?.Value;
      await cognito.send(new AdminDeleteUserCommand({ UserPoolId: h.out.UserPoolId, Username: u.Username! })).catch(() => undefined);
      if (sub) {
        const items = await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `USER#${sub}` } }));
        for (const i of items.Items ?? []) await ddb.send(new DeleteCommand({ TableName: h.out.TableName, Key: { PK: i.PK, SK: i.SK } }));
      }
    }
  }
  for (const Key of [{ PK: `PENDING#${CANONICAL}`, SK: "SIGNUP" }, { PK: `EMAILOWNER#${CANONICAL}`, SK: "OWNER" }]) await ddb.send(new DeleteCommand({ TableName: h.out.TableName, Key })).catch(() => undefined);
  await h.teardown();
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
