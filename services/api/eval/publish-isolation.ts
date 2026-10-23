/**
 * C2 live acceptance test: published apps are isolated, built server-side, and validated.
 *   STACK=CodaqDev npx tsx eval/publish-isolation.ts
 *
 * No AI usage: files are written directly via the files API, not generated.
 */
import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const h = new Harness(STACK);

const appFiles = (marker: string, color: string) => ({
  "index.html": '<div id="root"></div>',
  "src/main.jsx": 'import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);',
  "src/App.jsx": `export default function App(){ try{ localStorage.setItem("secret-${marker}","${marker}-value"); }catch(e){} return <h1 style={{color:"${color}"}}>${marker}</h1>; }`,
});
const brokenFiles = { "index.html": '<div id="root"></div>', "src/main.jsx": 'import App from "./App.jsx";', "src/App.jsx": 'import Gone from "./Nope.jsx";\nexport default function App(){ return <Gone/>; }' };

const fail: string[] = [];
const check = (name: string, ok: boolean, detail: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${JSON.stringify(detail)}`);
  if (!ok) fail.push(name);
};

async function publish(projectId: string, tamperHtml?: string) {
  // The client may send anything (or nothing); the server must build from saved files regardless.
  return h.api("POST", `/projects/${projectId}/publish`, tamperHtml ? { html: tamperHtml } : {});
}
const headerMap = (r: Response) => {
  const o: Record<string, string> = {};
  r.headers.forEach((v, k) => (o[k.toLowerCase()] = v));
  return o;
};
async function headers(url: string, tries = 20): Promise<Record<string, string>> {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(url, { redirect: "follow" });
    const csp = r.headers.get("content-security-policy") ?? "";
    if (r.status === 200 && csp.includes("sandbox")) return headerMap(r);
    await new Promise((res) => setTimeout(res, 6_000)); // CloudFront config/propagation
  }
  return headerMap(await fetch(url));
}

await h.setup(5_000_000);
try {
  const a = await h.createProject("iso-alpha", appFiles("ALPHA", "crimson"));
  const b = await h.createProject("iso-bravo", appFiles("BRAVO", "navy"));
  const pa = await publish(a);
  const pb = await publish(b);
  check("app A published (server-side build)", pa.status === 200 && typeof pa.body.url === "string", pa.status);
  check("app B published (server-side build)", pb.status === 200 && typeof pb.body.url === "string", pb.status);
  const urlA = pa.body.url as string;
  const urlB = pb.body.url as string;

  const hA = await headers(urlA);
  check("CSP sandbox (opaque origin, no allow-same-origin)", (hA["content-security-policy"] ?? "").includes("sandbox") && !(hA["content-security-policy"] ?? "").includes("allow-same-origin"), hA["content-security-policy"]);
  check("HSTS present", Boolean(hA["strict-transport-security"]), hA["strict-transport-security"]);
  check("X-Content-Type-Options nosniff", hA["x-content-type-options"] === "nosniff", hA["x-content-type-options"]);
  check("X-Frame-Options DENY", (hA["x-frame-options"] ?? "").toUpperCase() === "DENY", hA["x-frame-options"]);

  // Tamper: client sends attacker HTML; server must ignore it and keep serving the built app.
  const tamper = `<!doctype html><html><body><h1>TAMPERED-${Date.now()}</h1><script>document.title="pwned"</script></body></html>`;
  const pt = await publish(a, tamper);
  check("tampered publish still returns 200 (server rebuilds)", pt.status === 200, pt.status);
  let served = "";
  for (let i = 0; i < 15; i++) {
    served = await (await fetch(urlA, { headers: { "cache-control": "no-cache" } })).text();
    if (!served.includes("TAMPERED") && served.includes("importmap")) break;
    await new Promise((res) => setTimeout(res, 6_000));
  }
  check("served HTML is the server build, not the client's tampered HTML", !served.includes("TAMPERED") && served.includes("importmap"), { hasTamper: served.includes("TAMPERED"), hasRuntime: served.includes("importmap") });

  // A project that doesn't build must be refused.
  const broken = await h.createProject("iso-broken", brokenFiles);
  const pbroken = await publish(broken);
  check("a project that doesn't build is refused", pbroken.status === 400, { status: pbroken.status, code: pbroken.body?.code ?? pbroken.body?.error });

  // Cross-app isolation in a real browser (web security ON — do not disable it).
  const args = chromium.args.filter((x) => !/disable-web-security|disable-site-isolation|IsolateOrigins|site-per-process/.test(x));
  const browser = await puppeteer.launch({ executablePath: await chromium.executablePath(), args, headless: true });
  try {
    // Load A (its code writes secret-ALPHA), then B (writes secret-BRAVO). With a shared origin
    // (the old bug) B would see secret-ALPHA. With opaque origins it must not.
    const pageA = await browser.newPage();
    await pageA.goto(urlA, { waitUntil: "load", timeout: 45_000 });
    await new Promise((res) => setTimeout(res, 1500));
    const probeA = await pageA.evaluate(async (otherUrl) => {
      const out: Record<string, unknown> = {};
      out.origin = (globalThis as unknown as { origin: string }).origin;
      try { const r = await fetch(otherUrl); out.crossRead = (await r.text()).length; } catch (e) { out.crossRead = `blocked:${(e as Error).name}`; }
      return out;
    }, urlB);

    const pageB = await browser.newPage();
    await pageB.goto(urlB, { waitUntil: "load", timeout: 45_000 });
    await new Promise((res) => setTimeout(res, 1500));
    const probeB = await pageB.evaluate(() => {
      let stealAlpha: string | null = "ERR";
      try { stealAlpha = localStorage.getItem("secret-ALPHA"); } catch (e) { stealAlpha = `blocked:${(e as Error).name}`; }
      return { stealAlpha };
    });

    check("app A runs on an opaque origin (origin === null)", probeA.origin === "null" || probeA.origin === null, probeA.origin);
    check("app A cannot read app B's response (cross-origin fetch blocked)", String(probeA.crossRead).startsWith("blocked"), probeA.crossRead);
    check("app B cannot read a localStorage key app A wrote (storage not shared)", probeB.stealAlpha === null, probeB.stealAlpha);
  } finally {
    await browser.close();
  }
} finally {
  await h.teardown();
}
console.log(fail.length ? `\nFAILED: ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
