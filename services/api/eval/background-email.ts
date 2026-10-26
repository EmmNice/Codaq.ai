/**
 * Proves the autonomous agent keeps working in the background, then emails the result.
 *
 *  1. starts an Autonomous build and disconnects at once (like closing the tab),
 *  2. comes back mid-build with a new connection and checks the build is still running there,
 *  3. disconnects again and waits for the result through the HTTP API only (no socket at all),
 *  4. emails the finished build to TO with Codaq's own "your app is ready" email (the same template
 *     the platform sends), through SES from a verified sender.
 *
 *   STACK=CodaqDev TO=you@example.com FROM="Codaq <verified@sender>" npx tsx eval/background-email.ts
 */
import { Harness } from "./harness.js";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";

const TO = process.env.TO;
const FROM = process.env.FROM;
if (!TO || !FROM) throw new Error("set TO and FROM (SES-verified addresses while the account is in the SES sandbox)");
const PROMPT = process.env.PROMPT ?? "Can you run a news paper design for me for Spiderman";

const h = new Harness(process.env.STACK ?? "CodaqDev");
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 300)}`}`);
  if (!ok) fail.push(name);
};
const token = () => (h as unknown as { token: string }).token;
function socket(): Promise<{ ws: WebSocket; next: (pred: (m: any) => boolean, ms: number) => Promise<any> }> {
  const ws = new WebSocket(`${h.out.WsUrl}?token=${token()}`);
  const msgs: any[] = [];
  ws.onmessage = (e) => msgs.push(JSON.parse(String(e.data)));
  const next = async (pred: (m: any) => boolean, ms: number) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const m = msgs.find(pred);
      if (m) return m;
      await sleep(250);
    }
    throw new Error(`timed out; last ${JSON.stringify(msgs.slice(-2)).slice(0, 200)}`);
  };
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve({ ws, next });
    ws.onerror = () => reject(new Error("ws error"));
  });
}

await h.setup(5_000_000);
try {
  // Plus account (the clean chat layout), and the email address that should get the result.
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": "PRO" } }));
  const pid = await h.createProject("Spider-Man Daily");
  const started = Date.now();

  // 1. Start it autonomously, then leave straight away.
  const a = await socket();
  a.ws.send(JSON.stringify({ action: "generate", projectId: pid, model: "auto", prompt: PROMPT, autonomy: "auto" }));
  const status = await a.next((m) => m.type === "status" && m.stage === "generating", 90_000);
  a.ws.close();
  check("the build started in agent mode and the tab closed", status.mode === "agent", { model: status.modelLabel });

  // 2. Come back a minute later on a new connection.
  await sleep(60_000);
  const b = await socket();
  b.ws.send(JSON.stringify({ action: "subscribe", projectId: pid }));
  const resume = await b.next((m) => m.type === "resume" || m.type === "idle", 30_000);
  const steps = String(resume.transcript ?? "").split("\n").filter((l) => /^[+!]/.test(l));
  check("a minute later it is still working, with steps done while nobody watched", resume.type === "resume" && steps.length > 0, { type: resume.type, steps: steps.slice(-5) });
  b.ws.close();

  // 3. Nobody connected at all now: wait for the saved result through the HTTP API only.
  let gen: any = null;
  while (Date.now() - started < 20 * 60_000) {
    const p = (await h.api("GET", `/projects/${pid}`)).body;
    if (!p.active) {
      gen = (await h.generations(pid)).at(-1);
      break;
    }
    await sleep(15_000);
  }
  const minutes = ((Date.now() - started) / 60_000).toFixed(1);
  check("it finished on its own with no editor connected", Boolean(gen && gen.files?.length), { minutes, files: gen?.files?.length });
  const { files } = await h.project(pid);
  check("the app files are saved in the project", Object.keys(files).includes("src/App.jsx"), Object.keys(files).slice(0, 10));
  console.log(`checks: build=${gen?.checks?.build?.status} features=${JSON.stringify(gen?.checks?.featureTest?.results ?? [])}`);

  // 4. Email the result, written the way Codaq writes it.
  process.env.EMAIL_ENABLED = "true";
  process.env.EMAIL_FROM = FROM;
  process.env.EMAIL_DOMAIN = process.env.EMAIL_DOMAIN ?? "getcodaq.com";
  process.env.PUBLIC_SITE_URL = h.out.SiteUrl ?? process.env.PUBLIC_SITE_URL;
  const { sendEmail, emailLinks } = await import("../src/lib/email.js");
  const { buildComplete } = await import("@codaq/core");
  const links = emailLinks();
  const summary = String(gen?.message ?? "").replace(/<\/?summary>/g, "").trim().slice(0, 600);
  const content = buildComplete({ projectName: "Spider-Man Daily", projectUrl: `${links.appUrl}/workspace?p=${pid}`, summary: summary || undefined, preferencesUrl: `${links.appUrl}/settings?tab=notifications` }, links);
  const sent = await sendEmail({ to: TO, content, category: "noreply" });
  check(`Codaq's "build complete" email was sent to ${TO}`, sent.sent === true, sent);
  console.log(`\nsubject: ${content.subject}\n\n${content.text.slice(0, 1200)}`);
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
