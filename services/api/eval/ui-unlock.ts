/** Browser check (dev): a Free user taps a locked mode and sees the upgrade dialog.  npx tsx eval/ui-unlock.ts */
import { chromium, devices } from "playwright";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { Harness } from "./harness.js";
import { artifact } from "./artifacts.js";
const h = new Harness("CodaqDev");
const creds = h as unknown as { email: string; password: string };
await h.setup(1_000_000);
try {
  const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :f, onboardedAt = :o", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":f": "FREE", ":o": new Date().toISOString() } }));
  const me = (await h.api("GET", "/me")).body;
  console.log("modes:", JSON.stringify(me.modes.map((m: any) => [m.label, m.available, m.minPlan, m.models])));
  const sp = (await import("@sparticuz/chromium")).default;
  const browser = await chromium.launch({ executablePath: await sp.executablePath(), args: sp.args.filter((a) => a !== "--single-process") });
  const ctx = await browser.newContext({ ...devices["iPhone 13"] });
  const p = await ctx.newPage();
  const site = h.out.SiteUrl;
  await p.goto(`${site}/login`);
  await p.getByRole("button", { name: "Continue with Email" }).click();
  await p.getByLabel("Email").fill(creds.email);
  await p.getByLabel("Password", { exact: true }).fill(creds.password);
  await p.getByRole("button", { name: "Log in" }).click();
  await p.waitForURL(/\/(home|onboarding)/, { timeout: 30_000 });
  await p.goto(`${site}/home`);
  await p.locator("form").getByRole("button", { name: /Auto|Free/ }).first().click();
  await p.getByRole("option", { name: /Codaq Max/ }).click();
  await p.getByRole("dialog", { name: /Unlock/ }).waitFor();
  await p.screenshot({ path: artifact("unlock-models.png") });
  await p.getByRole("tab", { name: /More usage/ }).click();
  await p.screenshot({ path: artifact("unlock-usage.png") });
  console.log("dialog shown; upgrade link:", await p.getByRole("link", { name: /Upgrade to/ }).getAttribute("href"));
  await browser.close();
} finally {
  await h.teardown();
}
