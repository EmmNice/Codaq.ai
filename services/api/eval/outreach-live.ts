/**
 * Live check of Console → Outreach (personal notes) and Console → Email (Codaq's own emails) on a deployed stage, sending only to SES mailbox-simulator
 * addresses (nothing reaches a real inbox):
 *   STACK=CodaqDev OUTREACH_FROM=billing@enicehq.com npx tsx eval/outreach-live.ts
 * OUTREACH_FROM must be an address (or on a domain) verified for sending in SES.
 */
import { createHmac } from "node:crypto";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const stage = STACK.replace(/^Codaq/, "").toLowerCase();
const FROM = process.env.OUTREACH_FROM ?? "billing@enicehq.com";
const h = new Harness(STACK);
const lambda = new LambdaClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
let fail = 0;
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 300)}`}`);
  if (!ok) fail++;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function admin(role: string, sub: string, method: string, path: string, body?: unknown) {
  const [rawPath, query] = path.split("?");
  const event = {
    routeKey: "ANY /v1/{proxy+}",
    rawPath,
    queryStringParameters: query ? Object.fromEntries(new URLSearchParams(query)) : undefined,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    requestContext: { http: { method, sourceIp: "127.0.0.1" }, authorizer: { jwt: { claims: { sub, email: `${sub}@codaq.test`, "cognito:groups": `[${role}]` } } } },
  };
  const r = await lambda.send(new InvokeCommand({ FunctionName: `codaq-${stage}-adminapi`, Payload: Buffer.from(JSON.stringify(event)) }));
  const res = JSON.parse(Buffer.from(r.Payload ?? []).toString()) as { statusCode: number; body: string };
  return { status: res.statusCode, body: JSON.parse(res.body || "{}") };
}

const GROWTH = "eval-outreach-growth";
const SUPPORT = "eval-outreach-support";
const SUPER = "eval-outreach-super";
await h.setup(1_000_000);
const T = h.out.TableName!;
const staffKey = (sub: string) => ({ PK: `STAFF#${sub}`, SK: "PROFILE" });
const cfgKey = { PK: "CONFIG", SK: "PLATFORM" };
const cfgBefore = (await ddb.send(new GetCommand({ TableName: T, Key: cfgKey }))).Item ?? null;
const me = (await h.api("GET", "/me")).body;
const email = String(me.email);
try {
  for (const [sub, name] of [[GROWTH, "Grace Growth"], [SUPPORT, "Sam Support"], [SUPER, "Ola Owner"]] as const)
    await ddb.send(new PutCommand({ TableName: T, Item: { ...staffKey(sub), sub, email: `${sub}@codaq.test`, fullName: name, departments: [], createdAt: "2026-10-27T00:00:00Z", updatedAt: "2026-10-27T00:00:00Z" } }));
  await ddb.send(new UpdateCommand({ TableName: T, Key: cfgKey, UpdateExpression: "SET outreach = :o", ExpressionAttributeValues: { ":o": { companyName: "ENICE Technology Limited", postalAddress: "", maxRecipientsPerCampaign: 50, maxPerSenderPerDay: 50, maxPromoPerCustomerPerWeek: 5, announcementFrom: FROM } } }));
  await sleep(20_000); // platform config cache

  // ── Access ──────────────────────────────────────────────────────────────
  check("a support admin without the grant can't use Outreach", (await admin("CUSTOMER_SUPPORT_ADMIN", SUPPORT, "GET", "/v1/outreach")).status === 403);
  check("a growth admin can", (await admin("GROWTH_ADMIN", GROWTH, "GET", "/v1/outreach")).status === 200);
  check("a growth admin can't choose who may send", (await admin("GROWTH_ADMIN", GROWTH, "POST", `/v1/outreach/staff/${SUPPORT}`, { grant: true, reason: "eval" })).status === 403);
  const grant = await admin("SUPER_ADMIN", SUPER, "POST", `/v1/outreach/staff/${SUPPORT}`, { grant: true, reason: "eval: grant" });
  check("a super admin grants it to one person", grant.status === 200, grant.body);
  check("with the grant, the support admin can use Outreach", (await admin("CUSTOMER_SUPPORT_ADMIN", SUPPORT, "GET", "/v1/outreach")).status === 200);

  // ── Sender identity ─────────────────────────────────────────────────────
  const unverified = await admin("SUPER_ADMIN", SUPER, "POST", `/v1/outreach/staff/${GROWTH}`, { sender: { name: "Grace Growth", email: "grace@unverified-domain.example", replyTo: "success@simulator.amazonses.com" }, reason: "eval" });
  check("an unverified sender is saved but flagged", unverified.status === 200 && unverified.body.senderVerified === false, unverified.body);
  const content = { subject: "Hi {{first_name|there}}, quick question", body: "Hi {{first_name|there}},\n\nI'm {{sender_first_name}} from Codaq. Your ID is {{user_id}}. What are you building?\n\n{{sender_first_name}}" };
  const segment = { only: [email] };
  const pv0 = await admin("GROWTH_ADMIN", GROWTH, "POST", "/v1/outreach/preview", { ...content, segment });
  const blockedSend = await admin("GROWTH_ADMIN", GROWTH, "POST", "/v1/outreach/campaigns", { ...content, segment, reason: "eval", expectedRecipients: 1 });
  check("sending is refused while the sender isn't verified", blockedSend.status === 409 && blockedSend.body.error === "SENDER_NOT_VERIFIED", blockedSend.body);
  const ok = await admin("SUPER_ADMIN", SUPER, "POST", `/v1/outreach/staff/${GROWTH}`, { sender: { name: "Grace Growth", email: FROM, replyTo: "success@simulator.amazonses.com" }, reason: "eval" });
  check("a verified sender is accepted", ok.status === 200 && ok.body.senderVerified === true, ok.body);
  const noAddr = await admin("GROWTH_ADMIN", GROWTH, "POST", "/v1/outreach/campaigns", { ...content, segment, reason: "eval", expectedRecipients: 1 });
  check("sending is refused until the footer has a postal address", noAddr.status === 409 && noAddr.body.error === "NO_POSTAL_ADDRESS", noAddr.body);
  await ddb.send(new UpdateCommand({ TableName: T, Key: cfgKey, UpdateExpression: "SET outreach.postalAddress = :a", ExpressionAttributeValues: { ":a": "1 Test Road, Lagos" } }));
  await sleep(20_000);

  // ── Templates and preview ───────────────────────────────────────────────
  const bad = await admin("GROWTH_ADMIN", GROWTH, "POST", "/v1/outreach/templates", { name: "Bad", subject: "Hi", body: "Hello {{firstname}}" });
  check("an unknown placeholder is rejected with a plain reason", bad.status === 400 && /firstname/.test(bad.body.message), bad.body);
  const tpl = await admin("GROWTH_ADMIN", GROWTH, "POST", "/v1/outreach/templates", { name: "Welcome", ...content });
  check("a template is saved", tpl.status === 200 && tpl.body.id, tpl.body);
  const pv = await admin("GROWTH_ADMIN", GROWTH, "POST", "/v1/outreach/preview", { ...content, segment });
  const sample = pv.body.samples?.[0];
  check("the preview finds exactly the chosen customer", pv.status === 200 && pv.body.audience?.count === 1 && pv0.body.audience?.count === 1, pv.body.audience);
  const site0 = String(h.out.SiteUrl ?? "").replace(/\/$/, "");
  check("the unsubscribe link points at the live site", Boolean(sample) && sample.text.includes(`${site0}/unsubscribe?t=`), sample?.text?.match(/https:\/\/\S+unsubscribe/)?.[0]);
  check("the preview shows the email as it will be sent (values, footer)", Boolean(sample) && sample.text.includes(String(me.customerId)) && /Unsubscribe: \S+\/unsubscribe\?t=/.test(sample.text) && sample.text.includes("1 Test Road, Lagos"), sample?.text?.slice(-260));
  check("the email's HTML shows a short Unsubscribe link, not the address", Boolean(sample?.html) && />Unsubscribe<\/a>/.test(sample.html) && !/>https:\/\/\S+\/unsubscribe/.test(sample.html), sample?.html?.slice(-400));
  const test = await admin("GROWTH_ADMIN", GROWTH, "POST", "/v1/outreach/test", content);
  check("a test goes to the sender's own reply-to inbox", test.status === 200 && test.body.sentTo === "success@simulator.amazonses.com" && test.body.messageId, test.body);

  // ── Send and track ──────────────────────────────────────────────────────
  const started = Date.now();
  const send = await admin("GROWTH_ADMIN", GROWTH, "POST", "/v1/outreach/campaigns", { ...content, templateId: tpl.body.id, segment, reason: "eval: live outreach check", expectedRecipients: 1 });
  check("the campaign is accepted straight away (sending happens in the background)", send.status === 200 && send.body.campaign?.id && Date.now() - started < 15_000, { status: send.status, ms: Date.now() - started });
  const cid = send.body.campaign?.id as string;
  let detail: any = null;
  for (let i = 0; i < 30; i++) {
    await sleep(4000);
    detail = (await admin("GROWTH_ADMIN", GROWTH, "GET", `/v1/outreach/campaigns/${cid}`)).body;
    if (detail.campaign?.status === "done" || detail.campaign?.status === "failed") break;
  }
  const r = detail?.recipients?.[0];
  console.log(`  campaign ${detail?.campaign?.status} in ${Math.round((Date.now() - started) / 1000)}s, counts ${JSON.stringify(detail?.campaign?.counts)}`);
  check("the campaign finished with the one email sent", detail?.campaign?.status === "done" && detail.campaign.counts.sent === 1 && detail.campaign.counts.failed === 0, detail?.campaign);
  check("the recipient log has the provider's message id", r?.status === "sent" && typeof r.messageId === "string" && r.messageId.length > 10 && r.email === email, r);
  const retry = await admin("GROWTH_ADMIN", GROWTH, "POST", `/v1/outreach/campaigns/${cid}/retry`, { reason: "eval" });
  check("retrying a campaign with no failures resends nothing", retry.status === 200 && retry.body.requeued === 0, retry.body);

  // ── Unsubscribe ─────────────────────────────────────────────────────────
  const site = h.out.SiteUrl ?? h.out.WebAppUrl;
  const cfg = (await (await fetch(`${String(site).replace(/\/$/, "")}/config.json`)).json()) as { unsubscribeUrl?: string };
  check("the site knows the unsubscribe endpoint", typeof cfg.unsubscribeUrl === "string" && cfg.unsubscribeUrl.startsWith("https://"), cfg.unsubscribeUrl);
  const page = await fetch(`${String(site).replace(/\/$/, "")}/unsubscribe?t=x`);
  check("the /unsubscribe page is published", page.status === 200, page.status);
  const secret = JSON.parse((await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: `codaq-${stage}-app` }))).SecretString ?? "{}") as { signupHmacKey: string };
  const keyBytes = createHmac("sha256", secret.signupHmacKey).update("codaq-outreach-unsubscribe-v1").digest();
  const payload = Buffer.from(JSON.stringify({ s: h.sub, c: cid })).toString("base64url");
  const token = `${payload}.${createHmac("sha256", keyBytes).update(payload).digest("base64url").slice(0, 32)}`;
  const forged = `${Buffer.from(JSON.stringify({ s: "someone", c: cid })).toString("base64url")}.${token.split(".")[1]}`;
  check("a forged unsubscribe link is refused", (await fetch(`${cfg.unsubscribeUrl}?t=${encodeURIComponent(forged)}`)).status === 400);
  const peek = await fetch(`${cfg.unsubscribeUrl}?t=${encodeURIComponent(token)}`);
  const stillIn = await admin("GROWTH_ADMIN", GROWTH, "POST", "/v1/outreach/preview", { ...content, segment });
  check("just opening the link changes nothing (mail scanners)", peek.status === 200 && stillIn.body.audience?.count === 1, stillIn.body.audience);
  // A mail app's one-click unsubscribe posts to the List-Unsubscribe link (which carries scope=topic).
  const oneClick = await fetch(`${cfg.unsubscribeUrl}?scope=topic`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `List-Unsubscribe=One-Click&t=${encodeURIComponent(token)}` });
  const oneClickBody = await oneClick.json();
  check("one-click unsubscribe stops only that topic", oneClick.status === 200 && oneClickBody.ok === true && oneClickBody.scope === "topic" && oneClickBody.topic === "tips", oneClickBody);
  const after = await admin("GROWTH_ADMIN", GROWTH, "POST", "/v1/outreach/preview", { ...content, segment });
  check("…so the next tips email leaves them out", after.body.audience?.count === 0 && after.body.audience.excluded?.["turned off this topic"] === 1, after.body.audience);
  const prefs = (await h.api("GET", "/me")).body.notificationPrefs;
  check("…and their Settings show that topic off, the rest on", prefs?.topics?.tips === false && prefs?.topics?.offers === true && prefs?.promoEmails === true, prefs);
  const c2 = (await admin("GROWTH_ADMIN", GROWTH, "GET", `/v1/outreach/campaigns/${cid}`)).body.campaign;
  check("the campaign counts the unsubscribe", c2?.unsubscribed === 1, c2?.unsubscribed);

  // ── Email: Codaq's own emails (separate from Outreach) ─────────────────
  const home = await admin("GROWTH_ADMIN", GROWTH, "GET", "/v1/email");
  check("Email is its own section: growth admins open it, from Codaq's address", home.status === 200 && home.body.sender?.email === FROM && home.body.sender?.name === "Codaq" && home.body.canSendImportant === false, home.body.sender);
  check("Outreach's personal campaign isn't listed under Email", !(home.body.campaigns ?? []).some((c: { id: string }) => c.id === cid));
  check("…and isn't reachable from Email", (await admin("GROWTH_ADMIN", GROWTH, "GET", `/v1/email/campaigns/${cid}`)).status === 404);
  check("a support admin (no email permission) can't open Email", (await admin("CUSTOMER_SUPPORT_ADMIN", SUPPORT, "GET", "/v1/email")).status === 403);
  const offer = { subject: "Bonus credit this week", heading: "A little extra to build with", body: "Hi {{first_name|there}},\n\nUpgrade this week and get bonus credit.", category: "offers", cta: { label: "See plans", url: "https://getcodaq.com/pricing" } };
  const pvOffer = await admin("GROWTH_ADMIN", GROWTH, "POST", "/v1/email/preview", { ...offer, segment });
  const html = String(pvOffer.body.samples?.[0]?.html ?? "");
  check("an announcement preview is the branded email (logo, heading, button, short Unsubscribe)", pvOffer.status === 200 && pvOffer.body.audience?.count === 1 && /codaq-mark\.png/.test(html) && html.includes("A little extra to build with") && html.includes('href="https://getcodaq.com/pricing"') && />Unsubscribe<\/a>/.test(html), { audience: pvOffer.body.audience, problems: pvOffer.body.problems });
  const important = { subject: "An update to our Terms of Service", heading: "We've updated our Terms", body: "Hi {{first_name|there}},\n\nOur terms change in 30 days.", category: "important" };
  const growthImportant = await admin("GROWTH_ADMIN", GROWTH, "POST", "/v1/email/campaigns", { ...important, segment, reason: "eval", expectedRecipients: 1 });
  check("only super admins may send important notices", growthImportant.status === 403 && growthImportant.body.error === "IMPORTANT_NEEDS_SUPER_ADMIN", growthImportant.body);
  const outreachImportant = await admin("SUPER_ADMIN", SUPER, "POST", "/v1/outreach/preview", { ...content, category: "important", segment });
  check("Outreach can't send important notices (they're Codaq's)", outreachImportant.status === 400 && outreachImportant.body.error === "IMPORTANT_IS_EMAIL", outreachImportant.body);
  const promoImportant = await admin("SUPER_ADMIN", SUPER, "POST", "/v1/email/preview", { ...important, body: "Big sale: 20% off all plans!", segment });
  check("marketing wording is refused in an important notice", promoImportant.status === 200 && promoImportant.body.problems?.some((x: string) => /marketing/.test(x)), promoImportant.body.problems);
  // Unsubscribe from everything promotional (the page's "Stop all promotional emails").
  const all = await fetch(cfg.unsubscribeUrl!, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ t: token, scope: "all" }) });
  check("'Stop all promotional emails' works", all.status === 200 && (await all.json()).scope === "all");
  const pvOffer2 = await admin("GROWTH_ADMIN", GROWTH, "POST", "/v1/email/preview", { ...offer, segment });
  const pvImp = await admin("SUPER_ADMIN", SUPER, "POST", "/v1/email/preview", { ...important, segment });
  check("after that, offers leave them out…", pvOffer2.body.audience?.count === 0 && pvOffer2.body.audience.excluded?.["opted out"] === 1, pvOffer2.body.audience);
  const impText = String(pvImp.body.samples?.[0]?.text ?? "");
  check("…but an important notice still reaches them, with no unsubscribe", pvImp.body.audience?.count === 1 && !/unsubscribe/i.test(impText) && /important notice about your Codaq account/.test(impText), { audience: pvImp.body.audience, tail: impText.slice(-200) });
  const sendImp = await admin("SUPER_ADMIN", SUPER, "POST", "/v1/email/campaigns", { ...important, segment, reason: "eval: live important notice", expectedRecipients: 1 });
  const iid = sendImp.body.campaign?.id as string;
  let idetail: any = null;
  for (let i = 0; i < 30 && iid; i++) {
    await sleep(4000);
    idetail = (await admin("SUPER_ADMIN", SUPER, "GET", `/v1/email/campaigns/${iid}`)).body;
    if (["done", "failed"].includes(idetail.campaign?.status)) break;
  }
  check("the important notice is delivered to the unsubscribed customer", idetail?.campaign?.status === "done" && idetail.campaign.counts.sent === 1 && idetail.recipients?.[0]?.messageId, idetail?.campaign ?? sendImp.body);
  check("it's listed under Email, not Outreach", !((await admin("SUPER_ADMIN", SUPER, "GET", "/v1/outreach")).body.campaigns ?? []).some((c: { id: string }) => c.id === iid));
  const entries = [...((await admin("SUPER_ADMIN", SUPER, "GET", `/v1/audit?actor=${encodeURIComponent(`staff:${GROWTH}`)}`)).body.entries ?? []), ...((await admin("SUPER_ADMIN", SUPER, "GET", `/v1/audit?actor=${encodeURIComponent(`staff:${SUPER}`)}`)).body.entries ?? [])];
  const actions = new Set(entries.map((e: { action: string }) => e.action));
  check("sends, tests, templates and access changes are in the audit log", ["STAFF_OUTREACH_CAMPAIGN_STARTED", "STAFF_OUTREACH_TEST_SENT", "STAFF_OUTREACH_TEMPLATE_SAVED", "STAFF_OUTREACH_ACCESS_CHANGED"].every((a) => actions.has(a)), [...actions].filter((a) => String(a).includes("OUTREACH")));
} finally {
  if (cfgBefore) await ddb.send(new PutCommand({ TableName: T, Item: cfgBefore }));
  else await ddb.send(new UpdateCommand({ TableName: T, Key: cfgKey, UpdateExpression: "REMOVE outreach" })).catch(() => undefined);
  for (const sub of [GROWTH, SUPPORT, SUPER]) await ddb.send(new DeleteCommand({ TableName: T, Key: staffKey(sub) }));
  const { createHash } = await import("node:crypto");
  await ddb.send(new DeleteCommand({ TableName: T, Key: { PK: `OUTREACH_UNSUB#${createHash("sha256").update(email.toLowerCase()).digest("hex").slice(0, 32)}`, SK: "UNSUB" } }));
  await h.teardown();
}
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
