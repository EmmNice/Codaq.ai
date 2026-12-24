/**
 * Live check of what a builder sees on a phone, on a Free account:
 *  - a pasted key is refused before anything runs,
 *  - "Can you run a news paper design for me for Spiderman" BUILDS (no "does this sound good?"),
 *  - leaving mid-build (socket closed) and coming back (new socket + subscribe) shows the running
 *    task with what it did so far, and the rest of it, until done,
 *  - the result has no scaffold leftovers (tmp/, vite.svg), no hotlinked images, current dates.
 *
 *   STACK=CodaqLab npx tsx eval/live-resume.ts
 */
import { Harness } from "./harness.js";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";

const h = new Harness(process.env.STACK ?? "CodaqLab");
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 400)}`}`);
  if (!ok) fail.push(name);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A socket like the editor's. */
function open(): Promise<{ ws: WebSocket; msgs: any[]; wait: (pred: (m: any) => boolean, ms: number) => Promise<any> }> {
  const token = (h as unknown as { token: string }).token;
  const ws = new WebSocket(`${h.out.WsUrl}?token=${token}`);
  const msgs: any[] = [];
  const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    msgs.push(m);
    if (m.type === "permission_request") ws.send(JSON.stringify({ action: "permission", generationId: m.generationId, requestId: m.requestId, decision: "approved" }));
    for (const w of [...waiters]) if (w.pred(m)) {
      waiters.splice(waiters.indexOf(w), 1);
      w.resolve(m);
    }
  };
  const wait = (pred: (m: any) => boolean, ms: number) =>
    new Promise<any>((resolve, reject) => {
      const found = msgs.find(pred);
      if (found) return resolve(found);
      const t = setTimeout(() => reject(new Error(`timed out; last: ${JSON.stringify(msgs.slice(-2)).slice(0, 300)}`)), ms);
      waiters.push({ pred, resolve: (m) => (clearTimeout(t), resolve(m)) });
    });
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve({ ws, msgs, wait });
    ws.onerror = () => reject(new Error("ws error"));
  });
}

await h.setup(5_000_000);
try {
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": "FREE" } }));
  const pid = await h.createProject("Spiderman news");

  // ── A key pasted on its own: refused, nothing runs, nothing stored ──
  const k = await open();
  k.ws.send(JSON.stringify({ action: "generate", projectId: pid, model: "auto", prompt: "sk_sandbox_f469c015_unV59tQe1Z2-2sdl2qa0cFH6lVQeuGdfoHQMD4m16bU" }));
  const refused = await k.wait((m) => m.type === "error" || m.type === "status", 30_000);
  check("a pasted key is refused before any task starts", refused.type === "error" && refused.code === "SECRET_REMOVED", refused);
  k.ws.close();
  check("the key isn't stored in the project's history", !JSON.stringify(await h.generations(pid)).includes("sk_sandbox_"));
  await sleep(8_000);

  // ── Start a build, then leave ──
  const a = await open();
  a.ws.send(JSON.stringify({ action: "generate", projectId: pid, model: "auto", prompt: "Can you run a news paper design for me for Spiderman", autonomy: "ask" }));
  const status = await a.wait((m) => m.type === "status" && m.stage === "generating", 90_000);
  check("the request is built by the agent (not answered with a plan to confirm)", status.mode === "agent", status);
  const gid = status.generationId as string;
  await a.wait((m) => m.type === "delta", 120_000);
  await sleep(15_000);
  const before = a.msgs.filter((m) => m.type === "delta").length;
  a.ws.close(); // the user leaves (another page, phone locked)
  await sleep(25_000);

  // ── Come back ──
  const active = (await h.api("GET", `/projects/${pid}`)).body.active;
  check("reopening the project says a task is running", active?.generationId === gid, active);
  const b = await open();
  b.ws.send(JSON.stringify({ action: "subscribe", projectId: pid }));
  const resume = await b.wait((m) => m.type === "resume" || m.type === "idle", 30_000);
  check("the returning editor gets the running task", resume.type === "resume" && resume.generationId === gid && resume.mode === "agent", { type: resume.type, gid: resume.generationId, mode: resume.mode });
  const lines = String(resume.transcript ?? "").split("\n").filter(Boolean);
  check("…with what it did while nobody watched", lines.length > before, { before, now: lines.length, last: lines.slice(-3) });
  check("activity lines say what happened (not bare 'Writing')", lines.some((l) => /Writing \S+\.\w+|Installing packages|Choosing images/.test(l)), lines.slice(-6));
  const done = await b.wait((m) => (m.type === "done" || m.type === "error") && m.generationId === gid, 900_000);
  check("…and the end of it, on the new connection", done.type === "done", done.type === "error" ? done : { files: done.files?.length });
  b.ws.close();
  check("the project no longer reports a running task", !(await h.api("GET", `/projects/${pid}`)).body.active);

  // ── The result ──
  const { files } = await h.project(pid);
  const paths = Object.keys(files);
  check("no scaffold leftovers (tmp/, vite.svg, react.svg)", !paths.some((p) => /^tmp\/|vite\.svg$|react\.svg$/.test(p)), paths);
  check("files at the project root (src/App.jsx)", paths.includes("src/App.jsx"), paths.slice(0, 12));
  const code = Object.entries(files).filter(([p]) => /\.(jsx?|tsx?|html|json)$/.test(p)).map(([, c]) => c).join("\n");
  const imgUrls = [...code.matchAll(/https?:\/\/[^"'`)\s]+\.(?:jpe?g|png|webp|gif)[^"'`)\s]*/gi)].map((m) => m[0]);
  const foreign = imgUrls.filter((u) => !/images\.unsplash\.com|images\.pexels\.com|cloudfront\.net|amazonaws\.com/.test(u));
  check("no hotlinked images from other sites", foreign.length === 0, foreign.slice(0, 5));
  const years = [...code.matchAll(/\b(20\d\d)-\d\d-\d\d\b/g)].map((m) => Number(m[1]));
  check("sample dates are current, not years old", years.every((y) => y >= new Date().getFullYear() - 0), years.slice(0, 8));
  const pkg = files["package.json"] ? JSON.parse(files["package.json"]) : {};
  const vite = pkg.devDependencies?.vite ?? pkg.dependencies?.vite;
  check("no outdated Vite with known advisories", !vite || /\^?[6-9]\./.test(vite), vite);
  const gens = await h.generations(pid);
  const g = gens.find((x) => x.generationId === gid) ?? gens[gens.length - 1];
  const verification = g?.checks?.verification;
  check("the platform's own checks passed (build, browser, images)", g?.checks?.build?.status === "passed" && (!verification || verification.ok), { build: g?.checks?.build?.status, verification });
  console.log(`model ${g?.model}, charged $${(Number(g?.chargedMicro ?? 0) / 1e6).toFixed(2)}, files ${paths.length}, images ${imgUrls.length}`);
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
