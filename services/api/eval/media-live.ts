/**
 * Live check of keys & tokens, attachments (vision), narrated videos, published-app analytics and
 * custom domains on a deployed stage.
 *   STACK=CodaqDev PART=keys,vision,video,analytics,domains npx tsx eval/media-live.ts
 * Needs eval/fixtures: an image with the words "Fresh bread, daily" and a video whose voice says
 * "Lagos Loaves" (both made by media/video-render.ts).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { Harness } from "./harness.js";

const h = new Harness(process.env.STACK ?? "CodaqDev");
const parts = new Set((process.env.PART ?? "keys,vision,video,analytics,domains").split(","));
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 400)}`}`);
  if (!ok) fail.push(name);
};
const token = () => (h as unknown as { token: string }).token;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function run(projectId: string, prompt: string, extra: Record<string, unknown> = {}, timeoutMs = 900_000): Promise<{ done: any; transcript: string }> {
  const ws = new WebSocket(`${h.out.WsUrl}?token=${token()}`);
  let transcript = "";
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ action: "generate", projectId, model: "auto", prompt, autonomy: "auto", ...extra }));
    ws.onerror = () => reject(new Error("ws error"));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "delta" || m.type === "event") transcript += `${m.text ?? ""}\n`;
      if (m.type === "done" || m.type === "error") {
        clearTimeout(t);
        ws.close();
        resolve({ done: m, transcript });
      }
    };
  });
}
const latest = async (pid: string) => (await h.generations(pid)).at(-1);

async function upload(name: string, type: string, bytes: Buffer): Promise<string> {
  const r = await h.api("POST", "/attachments", { name, contentType: type, size: bytes.length });
  if (r.status !== 200) throw new Error(`upload url: ${r.status} ${JSON.stringify(r.body)}`);
  const put = await fetch(r.body.uploadUrl, { method: "PUT", headers: { "content-type": type }, body: bytes });
  if (!put.ok) throw new Error(`put ${put.status}`);
  return r.body.id;
}

const APP = {
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);',
  "src/App.jsx": 'export default function App() { return <main style={{ fontFamily: "sans-serif", padding: 40 }}><h1>Lagos Loaves</h1><p>Fresh bread every morning.</p></main>; }',
};

await h.setup(25_000_000);
try {
  const pid = await h.createProject("Lagos Loaves");
  const files = await h.api("PUT", `/projects/${pid}/files`, { files: APP });
  check("project files saved", files.status === 200, files.status);

  if (parts.has("keys")) {
    const fake = "rw_fake_token_0123456789abcdef_codaq_test";
    const reserved = await h.api("PUT", `/projects/${pid}/env`, { vars: { CODAQ_DB_SECRET: "x".repeat(20) } });
    check("CODAQ_* names are refused", reserved.status === 400 && reserved.body.error === "RESERVED_KEY", reserved.body);
    const put = await h.api("PUT", `/projects/${pid}/env`, { vars: { RAILWAY_TOKEN: fake } });
    check("a Railway token is saved", put.status === 200 && put.body.keys.includes("RAILWAY_TOKEN"), put.body);
    const list = await h.api("GET", `/projects/${pid}/env`);
    const v = list.body.vars.find((x: any) => x.key === "RAILWAY_TOKEN");
    check("the value is never returned, only a masked preview", v?.set && !JSON.stringify(list.body).includes(fake), v);
    const r = await run(pid, "List my Railway projects using my Railway token. Don't change my app.");
    const g = await latest(pid);
    const all = `${r.transcript}\n${g?.message ?? ""}\n${JSON.stringify(g ?? {})}`;
    check("it ran as an agent task (not a chat reply)", r.done.mode === "agent" || g?.mode === "agent", { mode: r.done.mode ?? g?.mode });
    check("the agent called Railway's API and reports its answer", /not authori[sz]ed|unauthori[sz]ed|invalid (token|credentials)|authentication|401|403/i.test(String(g?.message ?? "")), String(g?.message ?? "").slice(0, 400));
    check("the agent reached Railway (no proxy block)", !/not on the allowlist|403 Forbidden.*proxy|egress proxy/i.test(all) || /not authori[sz]ed/i.test(all), String(g?.message ?? "").slice(0, 300));
    check("the token value never appears in the task output", !all.includes(fake));
  }

  if (parts.has("vision")) {
    const img = await upload("menu-board.jpg", "image/jpeg", readFileSync(new URL("./fixtures/frames.jpg", import.meta.url)));
    const vid = await upload("promo.mp4", "video/mp4", readFileSync(new URL("./fixtures/promo.mp4", import.meta.url)));
    const other = await h.api("POST", "/attachments", { name: "x.exe", contentType: "application/octet-stream", size: 1000 });
    check("other file types are refused", other.status === 400 && other.body.error === "UNSUPPORTED_FILE", other.body);
    const r = await run(pid, "Don't build or change anything. Just answer: what words are written in the attached image, and what is the bakery called in the attached video's voice-over?", { attachments: [img, vid] });
    const g = await latest(pid);
    const msg = String(r.done.message ?? g?.message ?? "");
    console.log("  done:", JSON.stringify(r.done).slice(0, 600));
    check("the image was read", /fresh bread/i.test(msg), msg.slice(0, 400));
    check("the video was watched and heard", /lagos loaves/i.test(msg) && !/no (spoken )?voice|no speech/i.test(msg), msg.slice(0, 400));
    check("reading them was billed", (g?.chargedMicro ?? 0) > 0, g?.chargedMicro);
    const forged = await run(pid, "hello", { attachments: ["0123456789abcdef0123"] });
    check("someone else's or unknown attachment ids are refused", forged.done.type === "error" && forged.done.code === "ATTACHMENT_NOT_FOUND", forged.done);
  }

  if (parts.has("video")) {
    const r = await run(pid, process.env.VIDEO_PROMPT ?? "Make a short narrated promo video (about 10 seconds, 3 scenes) for Lagos Loaves bakery and give me the MP4 link. Don't change the app's files.");
    const g = await latest(pid);
    const msg = `${g?.message ?? ""} ${r.transcript}`;
    const url = msg.match(/https:\/\/[\w.-]+\/p\/[\w-]+\/[0-9a-f]{24}\.mp4/)?.[0];
    const files = await h.project(pid);
    console.log(`  METRICS changed-files=${(g?.files ?? []).length} version=${files.version} repairRounds=${g?.repairRounds ?? g?.checks?.repairRounds ?? "?"} charged=$${((g?.chargedMicro ?? 0) / 1e6).toFixed(3)} url=${url}`);
    check("the app's files were left alone", JSON.stringify(files.files) === JSON.stringify(APP), Object.keys(files.files));
    check("the agent returned an MP4 link", Boolean(url), String(g?.message ?? "").slice(0, 400));
    if (url) {
      const res = await fetch(url);
      const bytes = Buffer.from(await res.arrayBuffer());
      check("the MP4 is served", res.ok && res.headers.get("content-type") === "video/mp4" && bytes.length > 50_000, { status: res.status, type: res.headers.get("content-type"), bytes: bytes.length });
      check("the MP4 has an audio track (voice-over)", bytes.includes(Buffer.from("mp4a")), null);
    }
  }

  if (parts.has("clip")) {
    const before = (await h.api("GET", "/me")).body.balanceMicro;
    const r = await run(pid, "Make a short realistic video ad for Lagos Loaves bakery: real footage of fresh bread coming out of a wood-fired oven, with a short voice-over and the name as a title. Give me the MP4 link. Don't change the app's files.");
    const g = await latest(pid);
    const msg = `${g?.message ?? ""} ${r.transcript}`;
    const urls = [...msg.matchAll(/https:\/\/[\w.-]+\/p\/[\w-]+\/[0-9a-f]{24}\.mp4/g)].map((m) => m[0]);
    console.log("  urls:", urls, "\n  reply:", String(g?.message ?? "").slice(0, 500));
    const ledger = await h.api("GET", "/me/ledger");
    const entries = (ledger.body.entries ?? ledger.body.items ?? []) as any[];
    const clip = entries.find((e) => e.kind === "VIDEO_CLIP");
    check("the clip was charged as its own line", Boolean(clip) && Math.abs(clip.amountUsd ?? clip.amountMicro ?? 0) > 0, clip);
    const after = (await h.api("GET", "/me")).body.balanceMicro;
    console.log(`  balance ${before} -> ${after}`);
    const final = urls.at(-1);
    check("the agent returned the finished MP4", Boolean(final), urls);
    if (final) {
      const res = await fetch(final);
      const bytes = Buffer.from(await res.arrayBuffer());
      check("the MP4 is served with a voice-over track", res.ok && bytes.includes(Buffer.from("mp4a")), { status: res.status, bytes: bytes.length });
      writeFileSync(new URL("../../../../logs/clip-final.mp4", import.meta.url), bytes);
    }
  }

  if (parts.has("change")) {
    // Regression for read-only scoping: an ordinary change still edits files and is verified.
    const r = await run(pid, "Change the page heading to 'Lagos Loaves Bakery' and make it deep green.");
    const g = await latest(pid);
    const files = await h.project(pid);
    console.log(`  METRICS change: files=${(g?.files ?? []).length} version=${files.version} verified=${JSON.stringify(g?.checks?.evidence ?? g?.checks?.build ?? null).slice(0, 120)} charged=$${((g?.chargedMicro ?? 0) / 1e6).toFixed(3)}`);
    check("a normal change edits the app", /Lagos Loaves Bakery/.test(files.files["src/App.jsx"] ?? ""), r.done.type);
    check("and the platform still checked it", Boolean(g?.checks?.build?.status === "passed" || g?.checks?.evidence?.browserVerified), g?.checks?.build);
  }

  if (parts.has("analytics")) {
    const pub = await h.api("POST", `/projects/${pid}/publish`, {});
    check("published", pub.status === 200, pub.body);
    if (pub.status === 200) {
      const page = await (await fetch(pub.body.url)).text();
      check("the published page carries the visitor beacon", page.includes(`/a/${pid}`));
      for (let i = 0; i < 3; i++) await fetch(`${h.out.HttpApiUrl}/a/${pid}`, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ t: "v", p: "/" }) });
      await fetch(`${h.out.HttpApiUrl}/a/${pid}`, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ t: "e", m: "TypeError: cart is undefined", p: "/" }) });
      await sleep(1500);
      const a = await h.api("GET", `/projects/${pid}/analytics`);
      check("visits are counted", a.status === 200 && a.body.totals.views7 >= 3, a.body.totals);
      check("errors are counted with their message", a.body.totals?.errors7 >= 1 && a.body.recentErrors?.[0]?.message === "TypeError: cart is undefined", a.body.recentErrors);
      // A real visit: the beacon must work from the sandboxed page (opaque origin, no cookies).
      const chromium = (await import("@sparticuz/chromium")).default;
      const puppeteer = (await import("puppeteer-core")).default;
      const browser = await puppeteer.launch({ args: chromium.args.filter((x) => x !== "--single-process"), executablePath: await chromium.executablePath(), headless: true });
      const tab = await browser.newPage();
      await tab.goto(pub.body.url, { waitUntil: "networkidle0" });
      await tab.addScriptTag({ content: 'setTimeout(function () { throw new Error("visitor saw a bug"); }, 10);' });
      await sleep(3000);
      await browser.close();
      const b = await h.api("GET", `/projects/${pid}/analytics`);
      check("a real browser visit is counted from the sandboxed page", b.body.totals.views7 >= 4, b.body.totals);
      check("a real browser error is reported", (b.body.recentErrors ?? []).some((e: any) => /visitor saw a bug/.test(e.message)), b.body.recentErrors);
      const junk = await fetch(`${h.out.HttpApiUrl}/a/ffffffffffffffffffff`, { method: "POST", body: "{\"t\":\"v\"}" });
      check("beacons for unknown apps are accepted silently", junk.status === 204, junk.status);
    }
  }

  if (parts.has("domains")) {
    const g0 = await h.api("GET", `/projects/${pid}/domain`);
    check("domains are available", g0.status === 200 && g0.body.available === true, g0.body);
    const bad = await h.api("POST", `/projects/${pid}/domain`, { action: "connect", domain: "not a domain" });
    check("invalid domains are refused", bad.status === 400 && bad.body.error === "INVALID_DOMAIN", bad.body);
    const domain = `codaq-test-${Date.now().toString(36)}.getcodaq.net`;
    const c = await h.api("POST", `/projects/${pid}/domain`, { action: "connect", domain });
    check("a domain connects and asks for the DNS record", c.status === 200 && c.body.domain?.status === "dns_needed" && /cloudfront\.net$/.test(c.body.domain?.dns?.value ?? ""), c.body);
    const rm = await h.api("POST", `/projects/${pid}/domain`, { action: "remove" });
    check("the domain disconnects", rm.status === 200 && (rm.body.domain === null || rm.body.domain?.status === "removing"), rm.body);
  }
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
