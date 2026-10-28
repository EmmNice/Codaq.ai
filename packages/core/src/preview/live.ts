import type { BuildOutput } from "./build.js";

/**
 * Progressive preview (editor only, never published apps): the page tells the editor when it is
 * ready or crashed and what state it is in, so the editor can swap in a new build only once it
 * runs and carry the visitor's place (scroll, hash route, stored data) over to it.
 */
export interface PreviewState {
  scrollX: number;
  scrollY: number;
  /** location.hash, e.g. "#/cart" for a hash router. */
  hash: string;
  /** The page's in-memory localStorage / sessionStorage (sandboxed previews have no real storage). */
  storage: { local: Record<string, string>; session: Record<string, string> };
}

/** Messages a live preview posts to the editor (source "codaq-preview", type "live"). */
/** `id` is the load it came from, so a message from a document that was already replaced is ignored. */
export type LiveEvent = { id: string } & ({ event: "ready"; state: PreviewState | null } | { event: "crashed"; message: string } | { event: "state"; state: PreviewState });

/** Most stored data carried from one build to the next (the rest starts empty). */
export const MAX_RESTORED_STORAGE = 100_000;

/** Reads a "live" message from a preview window; null for anything else or malformed. */
export function parseLiveMessage(data: unknown): LiveEvent | null {
  const d = data as { source?: unknown; type?: unknown; event?: unknown; state?: unknown; message?: unknown; id?: unknown } | null;
  if (!d || d.source !== "codaq-preview" || d.type !== "live") return null;
  const id = typeof d.id === "string" ? d.id.slice(0, 64) : "";
  if (d.event === "crashed") return { id, event: "crashed", message: String(d.message ?? "").slice(0, 2000) };
  if (d.event !== "ready" && d.event !== "state") return null;
  const state = cleanState(d.state);
  if (d.event === "state") return state ? { id, event: "state", state } : null;
  return { id, event: "ready", state };
}

function cleanState(v: unknown): PreviewState | null {
  const s = v as Partial<PreviewState> | null;
  if (!s || typeof s !== "object") return null;
  const num = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.min(n, 1e6) : 0);
  const store = (o: unknown) => {
    const out: Record<string, string> = {};
    let size = 0;
    if (!o || typeof o !== "object") return out;
    for (const [k, val] of Object.entries(o as Record<string, unknown>)) {
      if (typeof val !== "string") continue;
      size += k.length + val.length;
      if (size > MAX_RESTORED_STORAGE) break;
      out[k] = val;
    }
    return out;
  };
  const hash = typeof s.hash === "string" && /^#[^\s<>"]{0,500}$/.test(s.hash) ? s.hash : "";
  return { scrollX: num(s.scrollX), scrollY: num(s.scrollY), hash, storage: { local: store(s.storage?.local), session: store(s.storage?.session) } };
}

/** Identifies what a build would show: equal signatures mean reloading would change nothing. */
export function previewSignature(build: BuildOutput, extra = ""): string {
  const s = JSON.stringify([build.entry, build.modules, build.imports, build.html, build.errors, extra]);
  let h1 = 0x811c9dc5;
  let h2 = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = (Math.imul(h2, 31) + c) | 0;
  }
  return `${s.length.toString(36)}.${(h1 >>> 0).toString(36)}.${(h2 >>> 0).toString(36)}`;
}

export type PreviewPlan = "load" | "skip" | "keep";

/**
 * What the editor does with a new build:
 * - "skip": it is the build already on screen (no reload, nothing is lost),
 * - "keep": it doesn't build, so the last working preview stays on screen,
 * - "load": load it (in the background; it is swapped in once it runs).
 * A reload the user asked for always loads.
 */
export function planPreview(a: { signature: string; shown: string | null; buildOk: boolean; hasWorking: boolean; force?: boolean }): PreviewPlan {
  if (a.force) return "load";
  if (a.shown !== null && a.signature === a.shown) return "skip";
  if (!a.buildOk && a.hasWorking) return "keep";
  return "load";
}

/** The page side: lifecycle and state messages, and restoring the previous build's state. */
export function liveRuntime(restore: PreviewState | null, id = ""): string {
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");
  // The id first: restored data may itself contain the text "__ID__".
  return LIVE_RUNTIME.replace("__ID__", () => json(String(id).slice(0, 64))).replace("__RESTORE__", () => json(restore ?? null));
}

const LIVE_RUNTIME = `
(function () {
  var restore = __RESTORE__;
  var id = __ID__;
  function send(event, extra) {
    var m = { source: "codaq-preview", type: "live", event: event, id: id };
    for (var k in extra) m[k] = extra[k];
    try { parent.postMessage(m, "*"); } catch (e) {}
  }
  function dump(s) {
    var out = {};
    try { for (var i = 0; i < s.length; i++) { var k = s.key(i); out[k] = s.getItem(k); } } catch (e) {}
    return out;
  }
  function snap() {
    return { scrollX: window.scrollX || 0, scrollY: window.scrollY || 0, hash: location.hash || "", storage: { local: dump(window.localStorage), session: dump(window.sessionStorage) } };
  }
  // Before any app code runs: the stored data and route the previous build had.
  if (restore) {
    [["localStorage", "local"], ["sessionStorage", "session"]].forEach(function (p) {
      var s = window[p[0]], data = restore.storage && restore.storage[p[1]];
      if (!s || !s.__codaqMemory || !data) return;
      for (var k in data) { try { s.setItem(k, data[k]); } catch (e) {} }
    });
    if (restore.hash && location.hash !== restore.hash) { try { history.replaceState(history.state, "", restore.hash); } catch (e) {} }
  }
  var timer = null;
  function later() {
    if (timer) return;
    timer = setTimeout(function () { timer = null; send("state", { state: snap() }); }, 250);
  }
  window.addEventListener("scroll", later, { passive: true });
  window.addEventListener("hashchange", later);
  window.addEventListener("popstate", later);
  ["localStorage", "sessionStorage"].forEach(function (n) {
    var s = window[n];
    if (!s || !s.__codaqMemory) return;
    ["setItem", "removeItem", "clear"].forEach(function (f) {
      var orig = s[f];
      s[f] = function () { var r = orig.apply(s, arguments); later(); return r; };
    });
  });
  var done = false;
  window.__codaqLive = function (type, message) {
    if (done) return;
    if (type === "crashed" || type === "blank") { done = true; send("crashed", { message: String(message || "").slice(0, 2000) }); return; }
    if (type !== "ready") return;
    done = true;
    var tries = 0;
    function place() {
      if (restore && (restore.scrollX || restore.scrollY)) window.scrollTo(restore.scrollX, restore.scrollY);
      // The page may still be growing (images, data): try again briefly until the position holds.
      if (restore && ++tries < 6 && Math.abs((window.scrollY || 0) - restore.scrollY) > 2) return setTimeout(place, 80);
      send("ready", { state: snap() });
    }
    place();
  };
})();
`;
