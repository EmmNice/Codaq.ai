import { describe, expect, it } from "vitest";
import { buildApp } from "./build.js";
import { previewDocument } from "./html.js";
import { MAX_RESTORED_STORAGE, parseLiveMessage, planPreview, previewSignature } from "./live.js";

const app = (label: string) => ({
  "index.html": "<html><head><title>T</title></head><body><div id=root></div></body></html>",
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);',
  "src/App.jsx": `export default function App() { return <h1>${label}</h1>; }`,
});

describe("progressive preview decisions", () => {
  it("the same build is skipped (no reload); a changed one loads", () => {
    const a = previewSignature(buildApp(app("One")));
    expect(previewSignature(buildApp(app("One")))).toBe(a);
    const b = previewSignature(buildApp(app("Two")));
    expect(b).not.toBe(a);
    expect(planPreview({ signature: a, shown: a, buildOk: true, hasWorking: true })).toBe("skip");
    expect(planPreview({ signature: b, shown: a, buildOk: true, hasWorking: true })).toBe("load");
  });

  it("a build that fails keeps the last working preview on screen", () => {
    const broken = buildApp({ ...app("x"), "src/App.jsx": "export default function App() { return <h1>; }" });
    expect(broken.errors.length).toBeGreaterThan(0);
    const sig = previewSignature(broken);
    expect(planPreview({ signature: sig, shown: "other", buildOk: false, hasWorking: true })).toBe("keep");
    // Nothing worked yet: show it (with its error), there's nothing better to show.
    expect(planPreview({ signature: sig, shown: null, buildOk: false, hasWorking: false })).toBe("load");
  });

  it("a reload the user asked for always loads", () => {
    expect(planPreview({ signature: "a", shown: "a", buildOk: true, hasWorking: true, force: true })).toBe("load");
  });

  it("editor options are part of the signature (visual editing rebuilds)", () => {
    const b = buildApp(app("One"));
    expect(previewSignature(b, "edit")).not.toBe(previewSignature(b, "view"));
  });
});

describe("live preview messages", () => {
  it("reads ready, crashed and state messages and ignores anything else", () => {
    const state = { scrollX: 0, scrollY: 420, hash: "#/cart", storage: { local: { cart: "[1,2]" }, session: {} } };
    expect(parseLiveMessage({ source: "codaq-preview", type: "live", event: "ready", state, id: "L1" })).toEqual({ id: "L1", event: "ready", state });
    expect(parseLiveMessage({ source: "codaq-preview", type: "live", event: "crashed", message: "boom" })).toEqual({ id: "", event: "crashed", message: "boom" });
    expect(parseLiveMessage({ source: "codaq-preview", type: "live", event: "state", state, id: "L1" })).toEqual({ id: "L1", event: "state", state });
    expect(parseLiveMessage({ source: "codaq-preview", type: "error", message: "x" })).toBeNull();
    expect(parseLiveMessage({ source: "elsewhere", type: "live", event: "ready" })).toBeNull();
    expect(parseLiveMessage(null)).toBeNull();
  });

  it("cleans what a page sends: bad numbers, odd hashes, non-string and oversized storage", () => {
    const big = "x".repeat(MAX_RESTORED_STORAGE);
    const r = parseLiveMessage({ source: "codaq-preview", type: "live", event: "state", state: { scrollX: -5, scrollY: "9", hash: "#<script>", storage: { local: { a: "1", b: 2, c: big }, session: null } } });
    expect(r).toEqual({ id: "", event: "state", state: { scrollX: 0, scrollY: 0, hash: "", storage: { local: { a: "1" }, session: {} } } });
  });
});

describe("preview document", () => {
  it("only the editor's preview gets the live runtime (published apps never post to a parent)", () => {
    const b = buildApp(app("One"));
    expect(previewDocument(b, { reportErrors: false })).not.toContain("__codaqLive =");
    const live = previewDocument(b, { reportErrors: false, live: { restore: { scrollX: 0, scrollY: 10, hash: "#/a", storage: { local: { k: "</script>" }, session: {} } } } });
    expect(live).toContain("__codaqLive =");
    // Restored values can't close the script tag.
    expect(live).not.toContain('"</script>"');
  });

  it("plain HTML apps get it too", () => {
    const b = buildApp({ "index.html": "<html><head></head><body><p>Hi</p></body></html>" });
    expect(previewDocument(b, { reportErrors: true, live: { restore: null } })).toContain("__codaqLive =");
  });
});
