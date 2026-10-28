"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { parseSelectionMessage, type PreviewSelection } from "@codaq/core/visual";
import { AlertTriangle, Monitor, RefreshCw, Smartphone, Tablet, Wand2 } from "lucide-react";
import { buildApp, type FileMap } from "@/lib/preview/build";
import { previewDocument, withBadge } from "@/lib/preview/html";
import { cn } from "@codaq/ui";

const VIEWPORTS = {
  desktop: { icon: Monitor, width: "100%", label: "Desktop" },
  tablet: { icon: Tablet, width: "768px", label: "Tablet" },
  mobile: { icon: Smartphone, width: "390px", label: "Mobile" },
} as const;

export interface PreviewError {
  message: string;
  stack?: string;
}

/**
 * Live preview. Runs the user's app in an iframe with sandbox="allow-scripts" and NO
 * allow-same-origin, which gives it an opaque origin: it cannot read Codaq cookies, storage,
 * tokens or the parent DOM. Communication is one-way via postMessage (errors → parent).
 */
/**
 * `streaming`: the agent is still writing. The preview keeps rebuilding as each file is
 * completed (the caller passes only complete files), and error reporting waits until the end.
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
  const [runtimeErrors, setRuntimeErrors] = useState<PreviewError[]>([]);
  const [doc, setDoc] = useState<{ html: string; buildErrors: { file: string; message: string }[] } | null>(null);

  const hasFiles = Object.keys(files).length > 0;
  const frame = useRef<HTMLIFrameElement | null>(null);
  const builtFrom = useRef<FileMap>({});
  const onSelectRef = useRef(onSelect);
  const highlightRef = useRef(highlight);
  useEffect(() => {
    onSelectRef.current = onSelect;
    highlightRef.current = highlight;
  });
  const editing = visualEdit && !streaming;
  const signature = useMemo(() => JSON.stringify(files), [files]);

  // Rebuild (debounced) whenever the set of complete files changes, including mid-generation.
  useEffect(() => {
    if (!hasFiles) return;
    const t = setTimeout(() => {
      const build = buildApp(files, "preview", { streaming, visualEdit: editing });
      setRuntimeErrors([]);
      builtFrom.current = files;
      const html = previewDocument(build, { reportErrors: !streaming, quietErrors: streaming, visualEdit: editing });
      // No badge while editing: it would sit on top of the app's own elements.
      setDoc({ html: badge && !editing ? withBadge(html) : html, buildErrors: build.errors });
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, nonce, streaming, badge, editing]);

  // Visual editing: selection from the iframe, highlight to the iframe.
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      // Only our own sandboxed (opaque-origin) preview window, and only well-formed messages.
      if (!win || e.source !== win || e.origin !== "null") return;
      const d = e.data as { source?: string; type?: string };
      if (d?.source !== "codaq-preview") return;
      if (d.type === "ready" && highlightRef.current) win.postMessage({ source: "codaq-host", type: "highlight", loc: highlightRef.current }, "*");
      if (d.type !== "select") return;
      const sel = parseSelectionMessage(e.data);
      if (sel) onSelectRef.current?.(sel, builtFrom.current);
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);
  useEffect(() => {
    const win = frame.current?.contentWindow;
    if (!win || !editing) return;
    win.postMessage(highlight ? { source: "codaq-host", type: "highlight", loc: highlight } : { source: "codaq-host", type: "clear" }, "*");
  }, [highlight, editing]);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { source?: string; type?: string; message?: string; stack?: string };
      if (d?.source !== "codaq-preview" || !["error", "console", "blank"].includes(d.type ?? "")) return;
      // Only accept messages from our own (opaque-origin) iframe.
      if (e.origin !== "null") return;
      setRuntimeErrors((errs) => (errs.length >= 5 || errs.some((x) => x.message === d.message) ? errs : [...errs, { message: d.message ?? "", stack: d.stack }]));
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  const problems = useMemo(
    () => [...(doc?.buildErrors ?? []).map((e) => `${e.file}: ${e.message}`), ...runtimeErrors.map((e) => e.message)],
    [doc, runtimeErrors],
  );
  useEffect(() => {
    if (!streaming && problems.length) onProblems?.(problems);
  }, [problems, streaming, onProblems]);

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
        ) : doc ? (
          <iframe
            ref={frame}
            key={nonce + doc.html.length}
            title="App preview"
            srcDoc={doc.html}
            sandbox="allow-scripts allow-forms allow-modals allow-popups"
            referrerPolicy="no-referrer"
            className={cn("h-full bg-white transition-[width] duration-300", viewport !== "desktop" && "my-3 rounded-xl border border-line")}
            style={{ width: VIEWPORTS[viewport].width, maxWidth: "100%" }}
          />
        ) : null}

        {streaming && (
          <div className="absolute top-3 right-3 flex items-center gap-2 rounded-full border border-pink/40 bg-charcoal/90 px-3 py-1 text-xs text-pink">
            <span className="size-1.5 animate-pulse rounded-full bg-pink" /> Working — the preview refreshes when the build is ready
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
