import type { BuildOutput } from "./build.js";

/**
 * Turns a build into one self-contained HTML document.
 *
 * Inside the page a small runtime:
 *  - provides window.process / import.meta.env shims and in-memory storage (sandboxed pages
 *    have no localStorage),
 *  - shows a readable error panel instead of a blank page when the app crashes,
 *  - tells the parent window when the app is ready, crashed, or rendered nothing.
 */
export function previewDocument(build: BuildOutput, opts: { reportErrors: boolean; quietErrors?: boolean }): string {
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");
  const runtime = `<script>${RUNTIME.replace("__REPORT__", String(opts.reportErrors)).replace("__QUIET__", String(Boolean(opts.quietErrors)))}</script>`;

  if (!build.entry && build.html.document) {
    // Plain HTML app: its own page, with the error runtime first so its scripts are covered.
    const ready = `<script>window.addEventListener("load", function () { window.__codaq && window.__codaq.post("ready", ""); });</script>`;
    const doc = build.html.document;
    return /<head\b[^>]*>/i.test(doc)
      ? doc.replace(/<head\b[^>]*>/i, (h) => `${h}\n${runtime}${ready}`)
      : `<!doctype html>\n<html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />${runtime}${ready}</head><body>${doc}</body></html>`;
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(build.html.title)}</title>
${build.html.head}
<script>${RUNTIME.replace("__REPORT__", String(opts.reportErrors)).replace("__QUIET__", String(Boolean(opts.quietErrors)))}</script>
<script src="https://cdn.tailwindcss.com"></script>
<style>html,body{margin:0}#__codaq_error{position:fixed;inset:0;z-index:2147483647;display:none;overflow:auto;background:#0b0b0e;color:#e4e4e7;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;padding:24px}#__codaq_error h1{font:600 15px system-ui,sans-serif;color:#fff;margin:0 0 4px}#__codaq_error p{font:13px system-ui,sans-serif;color:#a1a1aa;margin:0 0 16px}#__codaq_error pre{white-space:pre-wrap;background:#16161d;border:1px solid #2a2a36;border-radius:8px;padding:12px;margin:0;color:#ff8fa3}</style>
<script>
  (function () {
    const modules = ${json(build.modules)};
    const imports = ${json(build.imports)};
    // data: URLs (not blob:) because sandboxed pages have an opaque origin and browsers
    // refuse module scripts from opaque-origin blob URLs.
    const toDataUrl = (code) => {
      const bytes = new TextEncoder().encode(code);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return "data:text/javascript;base64," + btoa(binary);
    };
    for (const [spec, code] of Object.entries(modules)) imports[spec] = toDataUrl(code);
    const s = document.createElement("script");
    s.type = "importmap";
    s.textContent = JSON.stringify({ imports });
    document.currentScript.after(s);
  })();
</script>
</head>
<body>
<div id="root"></div>
<div id="__codaq_error"><h1>This app hit an error</h1><p>Codaq can fix this for you — use “Fix with AI” below the preview.</p><pre></pre></div>
<script type="module">
  const entry = ${json(build.entry)};
  if (!entry) {
    document.getElementById("root").innerHTML = '<div style="font:15px system-ui;padding:3rem;color:#71717a;text-align:center">Nothing to preview yet.</div>';
    window.__codaq.post("ready", "");
  } else {
    // esm.sh builds a package on its first request, which can time out once; retry before failing.
    const load = () => import(entry);
    load()
      .catch((e) => (/dynamically imported module|Importing a module script failed/i.test(String(e && e.message)) ? new Promise((r) => setTimeout(r, 2500)).then(load) : Promise.reject(e)))
      .then(() => window.__codaq.loaded())
      .catch((e) => window.__codaq.fail(e));
  }
</script>
</body>
</html>`;
}

/** Runs before any app code. Kept as plain ES2017 so it works everywhere. */
const RUNTIME = `
(function () {
  var report = __REPORT__;
  // While the agent is still writing, half-finished apps can throw; don't cover the page.
  var quiet = __QUIET__;
  function post(type, message, stack) {
    if (!report) return;
    try { parent.postMessage({ source: "codaq-preview", type: type, message: String(message || "").slice(0, 2000), stack: String(stack || "").slice(0, 2000) }, "*"); } catch (e) {}
  }
  function show(message) {
    var box = document.getElementById("__codaq_error");
    if (!box) { document.addEventListener("DOMContentLoaded", function () { show(message); }); return; }
    box.querySelector("pre").textContent = message;
    box.style.display = "block";
  }
  var failed = false;
  function fail(err) {
    var msg = (err && (err.message || err.reason)) || String(err);
    if (/Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i.test(msg)) {
      msg = "A package or file failed to load. Check package names in package.json and imports.\\n\\n" + msg;
    }
    if (failed) return;
    failed = true;
    if (quiet) return;
    show(msg + (err && err.stack ? "\\n\\n" + err.stack : ""));
    post("error", msg, err && err.stack);
  }
  window.__codaq = {
    post: post,
    fail: fail,
    loaded: function () {
      // Give React a moment to render, then flag a blank page.
      setTimeout(function () {
        var root = document.getElementById("root");
        var empty = root && !root.innerHTML.trim();
        if (empty && !failed) post("blank", "The app loaded but rendered nothing. Check that App is exported and mounted into #root.");
        post("ready", "");
      }, 600);
    },
  };
  window.addEventListener("error", function (e) { fail(e.error || e.message); });
  window.addEventListener("unhandledrejection", function (e) { fail(e.reason); });
  var origError = console.error;
  console.error = function () {
    var text = Array.prototype.map.call(arguments, String).join(" ");
    if (!/Warning:|tailwindcss.com should not be used/.test(text)) post("console", text);
    origError.apply(console, arguments);
  };

  // Shims for code written for Node / Vite.
  window.process = window.process || { env: { NODE_ENV: "production" } };
  window.__codaqEnv = { MODE: "production", PROD: true, DEV: false, BASE_URL: "/" };

  // Sandboxed previews have no Web Storage; provide an in-memory version.
  function memoryStorage() {
    var m = new Map();
    return {
      get length() { return m.size; },
      key: function (i) { return Array.from(m.keys())[i] || null; },
      getItem: function (k) { return m.has(String(k)) ? m.get(String(k)) : null; },
      setItem: function (k, v) { m.set(String(k), String(v)); },
      removeItem: function (k) { m.delete(String(k)); },
      clear: function () { m.clear(); },
    };
  }
  ["localStorage", "sessionStorage"].forEach(function (name) {
    try { window[name].getItem("x"); } catch (e) { Object.defineProperty(window, name, { value: memoryStorage(), configurable: true }); }
  });
})();
`;

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
