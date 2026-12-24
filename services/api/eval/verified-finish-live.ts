/**
 * Live check of "verified finish" (capability verifiedFinish) on a deployed stage: small edits are
 * where agents most often finish without re-checking. For each task, the record must show the
 * agent's own check after its last change (in a browser, or a build when the app has no page), or
 * that it was sent back once to do it, and its summary must report checks it actually ran.
 *   STACK=CodaqLab npx tsx eval/verified-finish-live.ts
 */
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqLab";
const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 500)}`}`);
  if (!ok) fail.push(n);
};
const APP = {
  "index.html": `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bakery</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>`,
  "src/main.jsx": `import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\nimport "./index.css";\ncreateRoot(document.getElementById("root")).render(<App />);\n`,
  "src/index.css": `body{margin:0;font-family:system-ui,sans-serif;background:#fffaf3;color:#3b2a1a}main{max-width:720px;margin:0 auto;padding:48px 20px}button{background:#b5651d;color:#fff;border:0;border-radius:8px;padding:10px 16px;font-size:16px;cursor:pointer}`,
  "src/App.jsx": `import { useState } from "react";\nexport default function App() {\n  const [count, setCount] = useState(0);\n  return (\n    <main>\n      <h1>Rosie's Bakery</h1>\n      <p>Fresh bread every morning.</p>\n      <button onClick={() => setCount(count + 1)}>Add a loaf ({count})</button>\n    </main>\n  );\n}\n`,
};
const TASKS = [
  "Change the heading to \"Rosie's Bakery & Café\" and make the button say \"Add to basket\" instead.",
  "Add a small opening-hours line under the paragraph: Mon–Sat 7am–6pm.",
  "Change the counter so it stops at 12: at 12 the button is disabled and the text \"That's a dozen!\" appears under it.",
];

const h = new Harness(STACK);
try {
  await h.setup(15_000_000);
  for (const prompt of TASKS) {
    const pid = await h.createProject(`Verified finish ${TASKS.indexOf(prompt) + 1}`, APP);
    const r = await h.generate(pid, prompt, { timeoutMs: 600_000 });
    const gens = await h.generations(pid);
    const g = (gens as Record<string, any>[])[0] ?? {};
    const c = (g.checks ?? {}) as Record<string, any>;
    const ev = (c.evidence ?? {}) as Record<string, any>;
    const msg = String(g.message ?? "");
    console.log("result:", JSON.stringify({ error: r.error, done: r.done ? { ...r.done, files: undefined, message: undefined } : null, gens: (gens as any[]).map((x) => ({ mode: x.mode, intent: x.intent, model: x.model })) }).slice(0, 600));
    console.log(`\n--- ${prompt}\nselfCheckRounds=${c.selfCheckRounds} repairRounds=${c.repairRounds} browserVerified=${ev.browserVerified} build=${c.build?.status} verification=${c.verification?.ok}\n${msg.slice(0, 700)}\n`);
    check(`"${prompt.slice(0, 40)}…": finished and verified in a browser after the last change`, ev.browserVerified === true && c.verification?.ok !== false, { selfCheckRounds: c.selfCheckRounds, browserVerified: ev.browserVerified, failures: c.verification?.failures });
    check(`"${prompt.slice(0, 40)}…": summary reports what was checked, without tool names`, /check|test|tried|opened|browser|build/i.test(msg) && !/check_build|check_in_browser|run_command|git_status/.test(msg), msg.slice(0, 300));
    check(`"${prompt.slice(0, 40)}…": the self-check sent it back at most once`, (c.selfCheckRounds ?? 0) <= 1, c.selfCheckRounds);
  }
} catch (e) {
  check("no unexpected error", false, (e as Error).stack);
} finally {
  await h.teardown().catch(() => undefined);
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
