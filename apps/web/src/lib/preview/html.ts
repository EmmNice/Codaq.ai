import type { BuildOutput } from "./build";

/**
 * Generates a self-contained HTML document that runs the built app. Modules are inlined as
 * Blob URLs (preview) or as files (publish). A small runtime reports errors to the parent
 * window so Codaq can show them and offer "Fix with AI".
 */
export function previewDocument(build: BuildOutput, opts: { reportErrors: boolean }): string {
  const moduleJson = JSON.stringify(build.modules).replace(/</g, "\\u003c");
  const importsJson = JSON.stringify(build.imports).replace(/</g, "\\u003c");
  const entry = JSON.stringify(build.entry);

  const reporter = opts.reportErrors
    ? `
  const post = (type, message, stack) => { try { parent.postMessage({ source: "codaq-preview", type, message: String(message).slice(0, 2000), stack: String(stack || "").slice(0, 2000) }, "*"); } catch {} };
  window.addEventListener("error", (e) => post("error", e.message, e.error && e.error.stack));
  window.addEventListener("unhandledrejection", (e) => post("error", (e.reason && e.reason.message) || e.reason, e.reason && e.reason.stack));
  const origError = console.error;
  console.error = (...a) => { post("console", a.map(String).join(" ")); origError(...a); };
  window.__codaqReady = () => post("ready", "");`
    : "window.__codaqReady = () => {};";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(build.html.title)}</title>
${build.html.head}
<script src="https://cdn.tailwindcss.com"></script>
<style>html,body{margin:0}</style>
<script>
  // Sandboxed previews have an opaque origin where Web Storage throws; give apps an
  // in-memory replacement so code that uses localStorage still runs.
  (function () {
    function memoryStorage() {
      const m = new Map();
      return {
        get length() { return m.size; },
        key: (i) => Array.from(m.keys())[i] ?? null,
        getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
        setItem: (k, v) => void m.set(String(k), String(v)),
        removeItem: (k) => void m.delete(String(k)),
        clear: () => m.clear(),
      };
    }
    for (const name of ["localStorage", "sessionStorage"]) {
      try { window[name].getItem("x"); } catch { Object.defineProperty(window, name, { value: memoryStorage(), configurable: true }); }
    }
  })();
  ${reporter}
</script>
<script>
  (function () {
    const modules = ${moduleJson};
    const imports = ${importsJson};
    // data: URLs (not blob:) because the sandboxed preview has an opaque origin, and
    // browsers refuse to load module scripts from opaque-origin blob URLs.
    const toDataUrl = (code) => {
      const bytes = new TextEncoder().encode(code);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return "data:text/javascript;base64," + btoa(binary);
    };
    for (const [spec, code] of Object.entries(modules)) {
      imports[spec] = toDataUrl(code);
    }
    const s = document.createElement("script");
    s.type = "importmap";
    s.textContent = JSON.stringify({ imports });
    document.currentScript.after(s);
  })();
</script>
</head>
<body>
<div id="root"></div>
<script type="module">
  const entry = ${entry};
  if (!entry) {
    document.getElementById("root").innerHTML = '<div style="font-family:system-ui;padding:2rem;color:#555">No entry file (src/main.jsx) yet.</div>';
  } else {
    import(entry).then(() => window.__codaqReady()).catch((e) => { console.error(e); throw e; });
  }
</script>
</body>
</html>`;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
