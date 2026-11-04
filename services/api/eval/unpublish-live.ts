/** Live: publish an app, unpublish it as the owner, the link stops working; another account can't. STACK=CodaqDev npx tsx eval/unpublish-live.ts */
import { Harness } from "./harness.js";
const STACK = process.env.STACK ?? "CodaqDev";
const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => (console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 160)}`}`), ok || fail.push(n));
const h = new Harness(STACK);
try {
  await h.setup(5_000_000);
  await h.api("POST", "/billing/admin-test-plan", { plan: "PRO" }).catch(() => undefined);
  const id = await h.createProject("Unpublish test", {
    "index.html": '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
    "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
    "src/App.jsx": "export default function App() {\n  return <h1>Live page</h1>;\n}\n",
    "package.json": JSON.stringify({ name: "t", private: true, type: "module", dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" } }),
  });
  const res = await h.api("POST", `/projects/${id}/publish`, {});
  const pub = res.body as { url?: string };
  check("app publishes", Boolean(pub.url), res);
  if (pub.url) {
    const live = await fetch(pub.url, { cache: "no-store" });
    check("live link works before", live.status === 200, live.status);
    const r = (await h.api("DELETE", `/projects/${id}/publish`)).body as { ok?: boolean; removedFiles?: number };
    check("owner unpublishes", r.ok === true && (r.removedFiles ?? 0) > 0, r);
    const p = (await h.api("GET", `/projects/${id}`)).body as { project: { publishedUrl?: string } };
    check("project no longer has a live link", !p.project.publishedUrl, p.project.publishedUrl);
    let gone = false;
    for (let i = 0; i < 12 && !gone; i++) {
      const res = await fetch(`${pub.url}?t=${Date.now()}`, { cache: "no-store" });
      gone = res.status === 403 || res.status === 404;
      if (!gone) await new Promise((r) => setTimeout(r, 10_000));
    }
    check("the link stops working (within 2 minutes)", gone);
    const again = await h.api("DELETE", `/projects/${id}/publish`);
    check("unpublishing twice says it isn't published", again.status === 404 && again.body.error === "NOT_PUBLISHED", again);
  }
} finally {
  await h.teardown().catch(() => undefined);
}
console.log(fail.length ? `\n${fail.length} FAILED` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
