/**
 * Browser check of the Console with a real staff sign-in (password + authenticator), on a
 * temporary GROWTH_ADMIN account that's deleted at the end:
 *   STACK=CodaqDev npx tsx eval/ui-outreach.ts
 * Covers: sign-in with MFA setup, tokens kept in the tab (sessionStorage, not localStorage),
 * a reload staying signed in, Outreach starters, and Preview showing the email.
 */
import { createHmac } from "node:crypto";
import { AdminAddUserToGroupCommand, AdminCreateUserCommand, AdminDeleteUserCommand, CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import { chromium } from "playwright";
import { artifact } from "./artifacts.js";

const STACK = process.env.STACK ?? "CodaqDev";
const out = Object.fromEntries(((await new CloudFormationClient({}).send(new DescribeStacksCommand({ StackName: STACK }))).Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey!, o.OutputValue!]));
const POOL = out.StaffUserPoolId ?? Object.entries(out).find(([k]) => /StaffPool/i.test(k))?.[1];
const CONSOLE = String(out.ConsoleUrl).replace(/\/$/, "");
const TABLE = out.TableName!;
const cognito = new CognitoIdentityProviderClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const email = `success+console${Date.now().toString(36)}@simulator.amazonses.com`;
const temp = `Tmp-${Math.random().toString(36).slice(2)}Aa1!xyz`;
const password = `Ev4l-${Math.random().toString(36).slice(2)}Aa1!Zq`;
let fail = 0;
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 300)}`}`);
  if (!ok) fail++;
};

/** RFC 6238 TOTP from a base32 secret. */
function totp(secret: string, at = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of secret.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", key).update(msg).digest();
  const o = h[h.length - 1]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

console.log(`console ${CONSOLE}, pool ${POOL}`);
const created = await cognito.send(new AdminCreateUserCommand({ UserPoolId: POOL, Username: email, TemporaryPassword: temp, MessageAction: "SUPPRESS", UserAttributes: [{ Name: "email", Value: email }, { Name: "email_verified", Value: "true" }] }));
const sub = created.User!.Attributes!.find((a) => a.Name === "sub")!.Value!;
await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: POOL, Username: email, GroupName: "GROWTH_ADMIN" }));
await ddb.send(new PutCommand({ TableName: TABLE, Item: { PK: `STAFF#${sub}`, SK: "PROFILE", sub, email, fullName: "Grace Console", departments: [], GSI2PK: "STAFFPROFILES", GSI2SK: "Grace Console", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } }));

const sp = (await import("@sparticuz/chromium")).default;
const browser = await chromium.launch({ executablePath: await sp.executablePath(), args: sp.args.filter((a) => a !== "--single-process") });
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
const apiErrors: string[] = [];
const cspBlocks: string[] = [];
const apiHosts = new Set<string>();
page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) cspBlocks.push(m.text().slice(0, 200)); });
page.on("request", (r) => { if (new URL(r.url()).pathname.startsWith("/v1/")) apiHosts.add(new URL(r.url()).origin); });
if (process.env.TRACE) page.on("console", (m) => console.log("BROWSER", m.type(), m.text().slice(0, 300)));
if (process.env.TRACE) page.on("framenavigated", (f) => f === page.mainFrame() && console.log("NAV", f.url()));
page.on("response", (r) => {
  if (r.url().includes("/v1/") && r.status() >= 400) apiErrors.push(`${r.status()} ${new URL(r.url()).pathname}`);
});
try {
  await page.goto(`${CONSOLE}/login`, { waitUntil: "networkidle" });
  // The tab still holds the idle stamp of an old session (signed out for inactivity hours ago):
  // a fresh sign-in must not be signed straight back out (the owner hit this on 2026-10-27).
  await page.evaluate(() => sessionStorage.setItem("codaq-console-last-active", String(Date.now() - 5 * 3_600_000)));
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(temp);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("New password").fill(password, { timeout: 20_000 });
  await page.getByRole("button", { name: "Continue" }).click();
  const secret = (await page.locator("p.font-mono").first().textContent({ timeout: 20_000 }))!.trim();
  await page.getByLabel("Authentication code").fill(totp(secret));
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 });
  await page.waitForTimeout(3000);
  if (process.env.TRACE) console.log("TRACE", await page.evaluate(() => JSON.stringify({ url: location.href, keys: Object.keys(sessionStorage), stamp: sessionStorage.getItem("codaq-console-last-active"), now: Date.now() })));
  check("a staff member signs in with password and authenticator, and stays in (even after an old idle sign-out in this tab)", !page.url().includes("/login"), page.url());

  const stored = await page.evaluate(() => ({ local: Object.keys(localStorage).filter((k) => k.includes("Cognito")).length, session: Object.keys(sessionStorage).filter((k) => k.includes("Cognito")).length }));
  check("sign-in tokens are kept in the tab only (not localStorage)", stored.local === 0 && stored.session > 0, stored);

  await page.goto(`${CONSOLE}/outreach`, { waitUntil: "networkidle" });
  await page.reload({ waitUntil: "networkidle" });
  await page.getByText("Compose").first().waitFor({ timeout: 20_000 });
  check("a reload stays signed in", !page.url().includes("/login"), page.url());

  const options = await page.locator("select").first().locator("option").allTextContents();
  check("the template picker offers the Codaq starters", options.some((o) => /Welcome, from a person/.test(o)) && options.length >= 7, options);
  await page.locator("select").first().selectOption({ label: "Check-in after the first build" });
  check("choosing a starter fills the subject", (await page.getByLabel("Subject").inputValue()) === "How did your first build go?");

  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByText(/Would go to/).waitFor({ timeout: 30_000 });
  const panel = await page.locator("text=Would go to").locator("xpath=ancestor::div[1]").innerText();
  const sample = await page.frameLocator("iframe[title^='Email to']").first().locator("body").innerText();
  check("Preview shows how many customers it would reach", /Would go to \d+ customer/.test(panel), panel.slice(0, 160));
  check("Preview shows the email filled in, with the footer", /How did your first build go|first build/i.test(sample + panel) && /Unsubscribe/.test(sample), sample.slice(0, 200));
  check("Preview explains what still blocks sending", (await page.getByText("Before you can send:").count()) === 1);
  await page.screenshot({ path: artifact("ui-outreach.png"), fullPage: false });
  // Email (Codaq's own emails): its own page, kind picker, branded preview.
  await page.goto(`${CONSOLE}/email`, { waitUntil: "networkidle" });
  await page.getByText("Compose").first().waitFor({ timeout: 20_000 });
  const kinds = await page.getByLabel("Kind of email").locator("option").allTextContents();
  check("the Email page offers the promotional topics and important notices", kinds.some((k) => /Offers and promotions/.test(k)) && kinds.some((k) => /Important notice/.test(k)), kinds);
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByText(/Would go to/).waitFor({ timeout: 30_000 });
  const frame = page.frameLocator("iframe[title^='Email to']").first();
  check("the Email preview shows the branded email with a short Unsubscribe link", (await frame.getByText("Unsubscribe", { exact: true }).count()) === 1 && (await frame.locator("h1").count()) === 1);
  const logo = frame.locator("img").first();
  await logo.evaluate((i: HTMLImageElement) => (i.complete ? null : new Promise((r) => (i.onload = i.onerror = r)))).catch(() => undefined);
  check("…with the Codaq logo showing", (await logo.evaluate((i: HTMLImageElement) => i.naturalWidth)) > 0);
  await logo.scrollIntoViewIfNeeded();
  await page.screenshot({ path: artifact("ui-email.png"), fullPage: false });
  // The other main pages load under the stricter policy too (a growth admin sees some as "no access").
  for (const path of ["/", "/users", "/support", "/settings", "/audit", "/profile"]) {
    await page.goto(`${CONSOLE}${path}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(800);
  }
  const forbidden = (e: string) => e.startsWith("403 ");
  check("no failed API calls on the page", apiErrors.filter((e) => !forbidden(e)).length === 0, apiErrors);
  check("the admin API is reached through the console's own address", apiHosts.size === 1 && apiHosts.has(CONSOLE), [...apiHosts]);
  check("nothing on the page is blocked by the security policy", cspBlocks.length === 0, cspBlocks);
  const injected = await page.evaluate(() => { const s = document.createElement("script"); s.textContent = "window.__injected = 1"; document.head.appendChild(s); return (window as unknown as { __injected?: number }).__injected ?? 0; });
  check("an injected inline script is blocked", injected === 0, injected);
} catch (e) {
  check("the browser flow ran", false, (e as Error).message.slice(0, 300));
  await page.screenshot({ path: artifact("ui-outreach-error.png") }).catch(() => undefined);
} finally {
  await browser.close();
  await cognito.send(new AdminDeleteUserCommand({ UserPoolId: POOL, Username: email })).catch(() => undefined);
  await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { PK: `STAFF#${sub}`, SK: "PROFILE" } })).catch(() => undefined);
}
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
