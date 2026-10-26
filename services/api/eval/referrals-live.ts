/**
 * Live referral check on a deployed stage: the dashboard and link through the real API, and a real
 * sign-up through the real /auth/signup with ?ref (Cognito → post-confirmation → referral recorded).
 *   STACK=CodaqDev npx tsx eval/referrals-live.ts
 */
import { AdminConfirmSignUpCommand, AdminDeleteUserCommand, CognitoIdentityProviderClient, ListUsersCommand } from "@aws-sdk/client-cognito-identity-provider";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { REFERRAL_CODE_PATTERN } from "@codaq/core";
import { Harness } from "./harness.js";

const h = new Harness(process.env.STACK ?? "CodaqDev");
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const cognito = new CognitoIdentityProviderClient({});
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 400)}`}`);
  if (!ok) fail.push(name);
};

await h.setup(0);
// A different simulator mailbox: Codaq treats "+tags" as the same inbox as the harness account.
const friend = "ooto@simulator.amazonses.com";
let friendSub: string | undefined;
try {
  const r = await h.api("GET", "/me/referrals");
  check("the dashboard answers with a link and code", r.status === 200 && REFERRAL_CODE_PATTERN.test(r.body.code) && r.body.link.endsWith(`/signup?ref=${r.body.code}`), r.body);
  check("the reward is a fixed $10 and starts at zero", r.body.rewardMicro === 10_000_000 && r.body.totals.signups === 0 && r.body.totals.earnedMicro === 0, r.body.totals);
  const again = await h.api("GET", "/me/referrals");
  check("the code doesn't change", again.body.code === r.body.code);
  check("signed-out callers can't read it", (await h.api("GET", "/me/referrals", undefined, "")).status === 401);

  // A friend signs up through the link (the harness solves the sign-up check, like the web app).
  const su = await h.api("POST", "/auth/signup", { email: friend, password: "Passw0rd-Ref-Test-1", termsVersion: "2026-10-01", ref: r.body.code.toLowerCase() }, "");
  check("sign-up with ?ref is accepted", su.status === 200 || su.status === 201, su);
  const users = await cognito.send(new ListUsersCommand({ UserPoolId: h.out.UserPoolId, Filter: `email = "${friend}"` }));
  const u = users.Users?.[0];
  if (u) {
    await cognito.send(new AdminConfirmSignUpCommand({ UserPoolId: h.out.UserPoolId, Username: u.Username! }));
    friendSub = u.Attributes?.find((a) => a.Name === "sub")?.Value;
    await new Promise((res) => setTimeout(res, 3000));
    const ref = (await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `REFERRAL#${friendSub}`, SK: "REFERRAL" }, ConsistentRead: true }))).Item;
    // This mailbox may have had an account in an earlier run: then the referral must be refused
    // (a recycled email isn't a new customer). Both are correct outcomes; which one is expected
    // depends on whether the account got the one-time sign-up credit.
    const fp = (await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `USER#${friendSub}`, SK: "PROFILE" }, ConsistentRead: true }))).Item;
    const fresh = Number(fp?.balanceMicro ?? 0) > 0;
    check(`the confirmed friend is recorded for this account (${fresh ? "pending" : "refused: email used before"})`, ref?.referrerSub === h.sub && ref?.referee?.status === (fresh ? "pending" : "rejected") && ref?.referrer?.status === (fresh ? "pending" : "rejected") && (fresh || ref?.flags?.includes("email_reused")), ref);
    check("same sign-up network as the referrer is flagged for review", Boolean(ref?.flags?.includes("same_ip")) || !fp?.signupIp, ref?.flags);
    const d = await h.api("GET", "/me/referrals");
    check("the dashboard shows the sign-up, masked", d.body.totals.signups === 1 && d.body.totals.pending === (fresh ? 1 : 0) && !JSON.stringify(d.body).includes(friend) && d.body.referrals[0]?.email === "o***o@simulator.amazonses.com", d.body);
    const me = await h.api("GET", "/me");
    check("nothing is credited before they subscribe", me.body.balanceMicro === 0, me.body.balanceMicro);
  } else check("the friend's account exists", false);
} finally {
  if (friendSub) {
    for (const k of [{ PK: `REFERRAL#${friendSub}`, SK: "REFERRAL" }, { PK: `USER#${friendSub}`, SK: "PROFILE" }]) await ddb.send(new DeleteCommand({ TableName: h.out.TableName, Key: k })).catch(() => undefined);
  }
  const users = await cognito.send(new ListUsersCommand({ UserPoolId: h.out.UserPoolId, Filter: `email = "${friend}"` })).catch(() => null);
  for (const x of users?.Users ?? []) await cognito.send(new AdminDeleteUserCommand({ UserPoolId: h.out.UserPoolId, Username: x.Username! })).catch(() => undefined);
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
