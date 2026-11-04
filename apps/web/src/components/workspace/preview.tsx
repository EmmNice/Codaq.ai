"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { parseSelectionMessage, type PreviewSelection } from "@codaq/core/visual";
import { parseLiveMessage, planPreview, previewSignature, type PreviewState } from "@codaq/core/preview";
import { AlertTriangle, History, Monitor, RefreshCw, Smartphone, Tablet, Wand2 } from "lucide-react";
import { buildApp, type FileMap } from "@/lib/preview/build";
import { previewDocument, withBadge } from "@/lib/preview/html";
import { cn } from "@codaq/ui";

const VIEWPORTS = {
  desktop: { icon: Monitor, width: "100%", label: "Desktop" },
  tablet: { icon: Tablet, width: "768px", label: "Tablet" },
  mobile: { icon: Smartphone, width: "390px", label: "Mobile" },
} as const;

/** A new build that hasn't said it's ready by then is shown anyway (slow package CDN). */
const SWAP_TIMEOUT_MS = 12_000;

export interface PreviewError {
  message: string;
  stack?: string;
}

/** One of the two preview frames: what it shows and what it was built from. */
interface Slot {
  html: string;
  /** Load id carried by the page's live messages (a replaced document's messages are ignored). */
  id: string;
  signature: string;
  builtFrom: FileMap;
  buildErrors: { file: string; message: string }[];
}

/**
 * Live preview. Runs the user's app in an iframe with sandbox="allow-scripts" and NO
 * allow-same-origin, which gives it an opaque origin: it cannot read Codaq cookies, storage,
 * tokens or the parent DOM. Communication is via postMessage only.
 *
 * Progressive and without flashes (double-buffered): a new build loads in a second, hidden frame
 * and is swapped in once it runs, carrying over the scroll position, hash route and stored data.
 * A build identical to the one on screen isn't reloaded. While the agent works, a change that
 * doesn't build or crashes leaves the last working preview on screen.
 *
 * `streaming`: the agent is still writing. The caller passes only complete files (or the latest
 * checkpoint that builds); error reporting waits until the end.
 */
export function Preview({
  files,
  streaming,
  onFix,
  onProblems,
  badge = true,
  visualEdit = false,
  onSelect,
  highlight = null,
  toolbar,
}: {
  files: FileMap;
  streaming: boolean;
  /** Show the "Made with Codaq" badge, as the published app will (off when a paid plan hides it). */
  badge?: boolean;
  onFix: (err: string) => void;
  /** Called when the finished app has build or runtime problems (used for automatic fixing). */
  onProblems?: (problems: string[]) => void;
  /**
   * Visual editing: elements carry their source location and a click selects one instead of
   * using the app. `builtFrom` is the exact file map the preview was built from, so an edit can
   * be refused when the files changed since (the element may have moved).
   */
  visualEdit?: boolean;
  onSelect?: (selection: PreviewSelection, builtFrom: FileMap) => void;
  /** Element (data-codaq-loc) to outline, e.g. the selection after a rebuild. */
  highlight?: string | null;
  /** Extra controls in the toolbar (visual editing toggle, undo/redo). */
  toolbar?: ReactNode;
}) {
  const [viewport, setViewport] = useState<keyof typeof VIEWPORTS>("desktop");
  const [nonce, setNonce] = useState(0);
  const [slots, setSlots] = useState<[Slot | null, Slot | null]>([null, null]);
  const [active, setActive] = useState<0 | 1>(0);
  const [pending, setPending] = useState<0 | 1 | null>(null);
  const [errors, setErrors] = useState<[PreviewError[], PreviewError[]]>([[], []]);
  /** The latest build's errors (also when the last working preview stays on screen). */
  const [latestErrors, setLatestErrors] = useState<{ file: string; message: string }[]>([]);
  /** The latest change doesn't build or crashed, so an earlier, working preview is on screen. */
  const [kept, setKept] = useState(false);

  const hasFiles = Object.keys(files).length > 0;
  const frames = [useRef<HTMLIFrameElement | null>(null), useRef<HTMLIFrameElement | null>(null)] as const;
  // Mirrors of state, read by message handlers and the rebuild effect.
  const live = useRef({ slots, active, pending, streaming, working: false, state: null as PreviewState | null, lastNonce: 0, seq: 0 });
  useEffect(() => {
    Object.assign(live.current, { slots, active, pending, streaming });
  }, [slots, active, pending, streaming]);
  const onSelectRef = useRef(onSelect);
  const highlightRef = useRef(highlight);
  useEffect(() => {
    onSelectRef.current = onSelect;
    highlightRef.current = highlight;
  });
  const editing = visualEdit && !streaming;
  const signature = useMemo(() => JSON.stringify(files), [files]);

  /** Shows `slot` (it ran, or it's the truthful end result). */
  const swapTo = (i: 0 | 1, working: boolean, state: PreviewState | null) => {
    live.current.working = working;
    if (state) live.current.state = state;
    setActive(i);
    setPending(null);
    setKept(false);
  };

  // Rebuild (debounced) whenever the files change, including mid-task.
  useEffect(() => {
    if (!hasFiles) return;
    const t = setTimeout(() => {
      const cur = live.current;
      const force = nonce !== cur.lastNonce;
      cur.lastNonce = nonce;
      const build = buildApp(files, "preview", { streaming, visualEdit: editing });
      const sig = previewSignature(build, `${editing}|${badge}|${streaming}`);
      setLatestErrors(build.errors);
      const loading = cur.pending !== null ? cur.slots[cur.pending] : null;
      const shown = cur.slots[cur.active];
      const plan = planPreview({ signature: sig, shown: loading?.signature ?? shown?.signature ?? null, buildOk: build.errors.length === 0, hasWorking: cur.working, force });
      if (plan === "skip") {
        if (!loading) setKept(false);
        return;
      }
      if (plan === "keep") {
        setKept(true);
        return;
      }
      const id = `L${++cur.seq}`;
      const doc = previewDocument(build, { reportErrors: !streaming, quietErrors: streaming, visualEdit: editing, live: { restore: force ? null : cur.state, id } });
      // No badge while editing: it would sit on top of the app's own elements.
      const slot: Slot = { html: badge && !editing ? withBadge(doc) : doc, id, signature: sig, builtFrom: files, buildErrors: build.errors };
      // Nothing on screen yet: load in place. Otherwise load behind the current preview.
      const target: 0 | 1 = shown ? ((cur.active ^ 1) as 0 | 1) : cur.active;
      setErrors((e) => (target === 0 ? [[], e[1]] : [e[0], []]));
      setSlots((s) => (target === 0 ? [slot, s[1]] : [s[0], slot]));
      if (!shown) {
        live.current.working = false;
        setPending(null);
        setKept(false);
      } else setPending(target);
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, nonce, streaming, badge, editing]);

  // A background load that never reports ready (slow CDN, no load event): show it anyway.
  useEffect(() => {
    if (pending === null) return;
    const t = setTimeout(() => {
      if (live.current.pending === pending) swapTo(pending, false, null);
    }, SWAP_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [pending, slots]);

  // Lifecycle and state messages from the two frames.
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== "null") return;
      const i = frames.findIndex((f) => f.current?.contentWindow && e.source === f.current.contentWindow);
      if (i < 0) return;
      const idx = i as 0 | 1;
      const m = parseLiveMessage(e.data);
      const cur = live.current;
      const slot = cur.slots[idx];
      if (!m || !slot || m.id !== slot.id) return;
      if (m.event === "state") {
        if (idx === cur.active) cur.state = m.state;
        return;
      }
      if (idx === cur.pending) {
        if (m.event === "ready") swapTo(idx, slot.buildErrors.length === 0, m.state);
        else if (cur.streaming && cur.working) {
          // An intermediate version that crashes: keep showing the last working one.
          setPending(null);
          setKept(true);
        } else swapTo(idx, false, null); // the end result: show it as it is (with its error)
      } else if (idx === cur.active) {
        if (m.event === "ready") {
          cur.working = slot.buildErrors.length === 0;
          if (m.state) cur.state = m.state;
        } else cur.working = false;
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Visual editing: selection from the shown frame, highlight to it.
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const win = frames[live.current.active].current?.contentWindow;
      const other = frames[live.current.active ^ 1].current?.contentWindow;
      // Only our own sandboxed (opaque-origin) preview windows, and only well-formed messages.
      if (e.origin !== "null" || !e.source || (e.source !== win && e.source !== other)) return;
      const d = e.data as { source?: string; type?: string };
      if (d?.source !== "codaq-preview") return;
      if (d.type === "ready" && highlightRef.current) (e.source as Window).postMessage({ source: "codaq-host", type: "highlight", loc: highlightRef.current }, "*");
      if (d.type !== "select" || e.source !== win) return;
      const sel = parseSelectionMessage(e.data);
      if (sel) onSelectRef.current?.(sel, live.current.slots[live.current.active]?.builtFrom ?? {});
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const win = frames[active].current?.contentWindow;
    if (!win || !editing) return;
    win.postMessage(highlight ? { source: "codaq-host", type: "highlight", loc: highlight } : { source: "codaq-host", type: "clear" }, "*");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight, editing, active]);

  // Runtime errors, per frame (the one on screen is what the user is told about).
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { source?: string; type?: string; message?: string; stack?: string };
      if (d?.source !== "codaq-preview" || !["error", "console", "blank"].includes(d.type ?? "")) return;
      // Only accept messages from our own (opaque-origin) iframes.
      if (e.origin !== "null") return;
      const i = frames.findIndex((f) => f.current?.contentWindow && e.source === f.current.contentWindow);
      if (i < 0) return;
      const add = (errs: PreviewError[]) => (errs.length >= 5 || errs.some((x) => x.message === d.message) ? errs : [...errs, { message: d.message ?? "", stack: d.stack }]);
      setErrors((all) => (i === 0 ? [add(all[0]), all[1]] : [all[0], add(all[1])]));
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runtimeErrors = errors[active];
  const problems = useMemo(
    () => [...latestErrors.map((e) => `${e.file}: ${e.message}`), ...(kept ? [] : runtimeErrors.map((e) => e.message))],
    [latestErrors, runtimeErrors, kept],
  );
  useEffect(() => {
    if (!streaming && problems.length) onProblems?.(problems);
  }, [problems, streaming, onProblems]);

  const anyDoc = Boolean(slots[0] || slots[1]);
  return (
    <div className="flex h-full flex-col bg-obsidian">
      <div className="flex items-center gap-1 border-b border-line-soft px-2 py-1.5">
        <button type="button" onClick={() => setNonce((n) => n + 1)} className="btn-ghost p-1.5" aria-label="Reload preview">
          <RefreshCw className="size-3.5" />
        </button>
        <div className="mx-1 flex-1 truncate rounded-md bg-charcoal px-2.5 py-1 font-mono text-[11px] text-slate">{editing ? "editing visually · click an element" : "preview · sandboxed"}</div>
        {toolbar}
        {(Object.keys(VIEWPORTS) as (keyof typeof VIEWPORTS)[]).map((v) => {
          const Icon = VIEWPORTS[v].icon;
          return (
            <button
              key={v}
              type="button"
              aria-label={`${VIEWPORTS[v].label} view`}
              aria-pressed={viewport === v}
              onClick={() => setViewport(v)}
              className={cn("rounded-md p-1.5 transition", viewport === v ? "bg-pink/15 text-pink" : "text-slate hover:text-white")}
            >
              <Icon className="size-3.5" />
            </button>
          );
        })}
      </div>

      <div className="relative flex flex-1 justify-center overflow-auto bg-[#111116] p-0">
        {!hasFiles ? (
          <div className="flex flex-col items-center justify-center p-8 text-center text-sm text-slate">
            <Monitor className="mb-3 size-8 text-line" />
            Your app will appear here.
          </div>
        ) : anyDoc ? (
          <div className={cn("relative h-full transition-[width] duration-300", viewport !== "desktop" && "my-3")} style={{ width: VIEWPORTS[viewport].width, maxWidth: "100%" }}>
            {slots.map((slot, i) =>
              slot ? (
                <iframe
                  key={i}
                  ref={frames[i]}
                  title={i === active ? "App preview" : "App preview (loading)"}
                  aria-hidden={i !== active || undefined}
                  tabIndex={i === active ? undefined : -1}
                  data-preview-load={slot.id}
                  srcDoc={slot.html}
                  sandbox="allow-scripts allow-forms allow-modals allow-popups"
                  referrerPolicy="no-referrer"
                  className={cn("absolute inset-0 h-full w-full bg-white", viewport !== "desktop" && "rounded-xl border border-line", i !== active && "pointer-events-none opacity-0")}
                />
              ) : null,
            )}
          </div>
        ) : null}

        {streaming && (
          <div className="absolute top-3 right-3 flex items-center gap-2 rounded-full border border-pink/40 bg-charcoal/90 px-3 py-1 text-xs text-pink">
            <span className="size-1.5 animate-pulse rounded-full bg-pink" /> Working. The preview updates as each change runs
          </div>
        )}
        {kept && (
          <div role="status" className="absolute bottom-3 left-3 flex max-w-[90%] items-center gap-2 rounded-full border border-line bg-charcoal/95 px-3 py-1 text-xs text-slate-2">
            <History className="size-3.5 shrink-0" /> Showing the last working preview. The latest change doesn&apos;t run yet.
          </div>
        )}
      </div>

      {problems.length > 0 && !streaming && (
        <div className="border-t border-danger/30 bg-danger/5 p-3">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-[#ffb3c1]">{problems.length === 1 ? "1 problem" : `${problems.length} problems`} in your app</p>
              <p className="mt-1 line-clamp-2 font-mono text-[11px] text-slate-2">{problems[0]}</p>
            </div>
            <button type="button" onClick={() => onFix(problems.slice(0, 3).join("\n"))} className="btn-primary shrink-0 px-3 py-1.5 text-xs">
              <Wand2 className="size-3.5" /> Fix with AI
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
