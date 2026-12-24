/**
 * Turns the agent loop's events into the customer's task timeline (@codaq/core timeline): narration,
 * reasoning, and tool rows that open to show what the tool did. Each detail is size-capped so a
 * WebSocket message stays far below API Gateway's 128 KB limit; secrets never get here (tool results
 * are already redacted, and file contents with secrets are refused before they're written).
 */
import { codeLang, splitTurnText, type TimelineStep, type ToolDetail } from "@codaq/core";
import type { LoopEvent } from "./loop.js";
import { redact } from "./tools.js";

const CAP = 6_000;
const cap = (v: unknown, n = CAP): { text?: string; cut: boolean } => {
  if (typeof v !== "string" || !v) return { cut: false };
  const t = redact(v);
  return t.length > n ? { text: `${t.slice(0, n)}\n…`, cut: true } : { text: t, cut: false };
};
const base = (p: string) => p.split("/").pop() ?? p;
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** Plain-language row label ("Wrote Layout.jsx", "Ran npm test"). */
export function toolLabel(tool: string, input: Record<string, unknown>, done: boolean, ok = true): string {
  const path = str(input.path) ?? str(input.from);
  const verb = (running: string, finished: string) => (done ? finished : running);
  switch (tool) {
    case "list_files":
      return verb("Looking at the project", "Looked at the project");
    case "read_file":
      return `${verb("Reading", "Read")} ${path ? base(path) : "a file"}`;
    case "read_files":
      return `${verb("Reading", "Read")} ${Array.isArray(input.paths) ? `${input.paths.length} files` : "files"}`;
    case "search_files":
      return `${verb("Searching", "Searched")} for "${String(input.pattern ?? input.query ?? "").slice(0, 40)}"`;
    case "write_file":
      return `${verb("Writing", "Wrote")} ${path ? base(path) : "a file"}`;
    case "edit_file":
      return `${verb("Editing", "Edited")} ${path ? base(path) : "a file"}`;
    case "delete_file":
      return `${verb("Deleting", "Deleted")} ${path ? base(path) : "a file"}`;
    case "rename_file":
      return `${verb("Renaming", "Renamed")} ${path ? base(path) : "a file"}`;
    case "run_command": {
      const c = String(input.command ?? "").split("\n")[0]!.slice(0, 60);
      return `${verb("Running", "Ran")} ${c || "a command"}`;
    }
    case "start_server":
      return verb("Starting the server", ok ? "Started the server" : "Tried to start the server");
    case "http_request":
      return `${verb("Calling", "Called")} ${String(input.method ?? "GET")} ${String(input.path ?? "/").slice(0, 50)}`;
    case "server_logs":
      return verb("Reading the server logs", "Read the server logs");
    case "check_build":
      return verb("Checking the build", ok ? "Checked the build" : "Build check found problems");
    case "check_in_browser":
      return `${verb("Testing in a browser", ok ? "Tested in a browser" : "Browser test found problems")}${input.viewport === "mobile" ? " (mobile)" : ""}`;
    case "look_at_page":
      return verb("Looking at the page", "Looked at the page");
    case "git_status":
      return verb("Reviewing the changes", "Reviewed the changes");
    case "find_images":
      return `${verb("Choosing images", "Chose images")}${input.query ? `: ${String(input.query).slice(0, 40)}` : ""}`;
    case "generate_image":
    case "create_graphic":
      return `${verb("Creating an image", "Created an image")}${input.prompt ? `: ${String(input.prompt).slice(0, 40)}` : ""}`;
    case "edit_image":
      return verb("Editing an image", "Edited an image");
    case "create_logo":
      return verb("Designing a logo", "Designed a logo");
    case "provision_database":
      return verb("Setting up the database", "Set up the database");
    case "web_search":
      return `${verb("Searching the web", "Searched the web")}${input.query ? `: ${String(input.query).slice(0, 50)}` : ""}`;
    case "fetch_url": {
      let host = "";
      try {
        host = new URL(String(input.url ?? "")).hostname;
      } catch {
        /* label without a host */
      }
      return `${verb("Reading", "Read")} ${host || "a web page"}`;
    }
    case "package_info":
      return `${verb("Looking up", "Looked up")} ${String(input.name ?? "a package").slice(0, 50)}`;
    case "push_to_repo":
      return verb("Pushing to the repository", ok ? "Pushed to the repository" : "Push to the repository failed");
    case "prepare_deployment":
      return verb("Preparing the deployment", "Prepared the deployment");
    case "use_template":
      return verb("Starting from a template", "Started from a template");
    case "add_module":
      return verb("Adding a module", "Added a module");
    case "ask_user":
      return verb("Asking you a question", "Asked you a question");
    case "request_permission":
      return verb("Asking for your permission", "Asked for your permission");
    case "request_secret":
      return verb("Asking for a key", "Asked for a key");
    default:
      return verb("Working", "Done");
  }
}

/** What a finished tool did, for its detail view. */
export function toolDetail(tool: string, input: Record<string, unknown>, result: Record<string, unknown> | undefined): ToolDetail | undefined {
  const r = result ?? {};
  const path = str(input.path) ?? str(r.path);
  let truncated = false;
  const take = (v: unknown, n?: number) => {
    const c = cap(v, n);
    truncated ||= c.cut;
    return c.text;
  };
  const d: ToolDetail = {};
  switch (tool) {
    case "write_file":
      d.path = path;
      d.lang = path ? codeLang(path) : undefined;
      d.code = take(input.content);
      break;
    case "edit_file":
    case "rename_file":
    case "delete_file":
      d.path = path;
      d.diff = take(r.diff);
      break;
    case "read_file":
      d.path = path;
      d.lang = path ? codeLang(path) : undefined;
      d.code = take(r.content, 2_500);
      break;
    case "run_command":
    case "start_server":
      d.command = take(input.command, 800);
      d.output = take([r.stdout, r.stderr, r.output, r.error].filter((x) => typeof x === "string" && x).join("\n"), 4_000);
      if (typeof r.exitCode === "number") d.exitCode = r.exitCode;
      break;
    case "http_request":
      d.command = `${String(input.method ?? "GET")} ${String(input.path ?? "/")}`;
      d.output = take(typeof r.body === "string" ? `${r.status ?? ""} ${r.body}` : JSON.stringify(r).slice(0, 2_000), 2_000);
      break;
    case "server_logs":
      d.output = take(r.logs ?? r.output, 4_000);
      break;
    case "check_build":
      d.problems = Array.isArray(r.errors) ? (r.errors as unknown[]).slice(0, 12).map((e) => String(e).slice(0, 300)) : undefined;
      if (r.ok && !d.problems?.length) d.text = "The app builds with no errors.";
      break;
    case "check_in_browser": {
      const problems = [...((r.pageErrors as unknown[]) ?? []), ...((r.consoleErrors as unknown[]) ?? []), ...((r.actionErrors as unknown[]) ?? []), ...((r.fix as unknown[]) ?? [])].map((e) => String(e).slice(0, 300)).slice(0, 10);
      if (problems.length) d.problems = problems;
      d.text = take(r.text, 1_200) ?? (r.ok ? "The page works." : undefined);
      break;
    }
    case "search_files":
      d.text = take(Array.isArray(r.matches) ? (r.matches as unknown[]).slice(0, 30).map((m) => (typeof m === "string" ? m : JSON.stringify(m))).join("\n") : r.output, 2_500);
      break;
    case "web_search": {
      const sources = Array.isArray(r.sources) ? (r.sources as { url?: string }[]).map((s) => String(s.url ?? "")).filter(Boolean).slice(0, 8) : [];
      d.text = take([typeof r.answer === "string" ? r.answer : "", sources.length ? `Sources:\n${sources.join("\n")}` : ""].filter(Boolean).join("\n\n"), 2_500);
      break;
    }
    case "fetch_url":
      d.command = take(input.url, 400);
      d.text = take([typeof r.title === "string" && r.title ? `# ${r.title}` : "", typeof r.text === "string" ? r.text : ""].filter(Boolean).join("\n\n"), 2_000);
      break;
    case "package_info":
      d.text = take(
        r.found === false
          ? String(r.note ?? "Not found.")
          : [`${String(r.name ?? input.name)} ${String(r.latest ?? "")}`.trim(), typeof r.description === "string" ? r.description : typeof r.summary === "string" ? r.summary : "", r.peerDependencies ? `Peer dependencies: ${JSON.stringify(r.peerDependencies)}` : "", r.engines ? `Engines: ${JSON.stringify(r.engines)}` : "", r.requiresPython ? `Python: ${String(r.requiresPython)}` : ""].filter(Boolean).join("\n"),
        1_500,
      );
      break;
    case "git_status":
      d.diff = take(Array.isArray(r.files) ? (r.files as { diff?: string; path: string }[]).map((f) => f.diff ?? `${f.path}`).join("\n\n") : undefined, 6_000);
      break;
    default:
      if (r.ok === false && r.error) d.problems = [String(r.error).slice(0, 400)];
  }
  if (r.ok === false && !d.problems && typeof r.error === "string") d.problems = [String(r.error).slice(0, 400)];
  if (truncated) d.truncated = true;
  const has = Object.entries(d).some(([k, v]) => k !== "lang" && k !== "path" && v !== undefined && (!Array.isArray(v) || v.length));
  return has ? d : undefined;
}

/** The timeline steps for one loop event (none for events the timeline doesn't show). */
export function stepsFor(e: LoopEvent, seq: () => string): TimelineStep[] {
  if (e.kind === "thinking" && e.text) return [{ kind: "think", id: seq(), text: e.text.slice(0, 4_000) }];
  if (e.kind === "text" && e.text) {
    const { think, say } = splitTurnText(e.text);
    return [...think.map((t) => ({ kind: "think" as const, id: seq(), text: t.slice(0, 4_000) })), ...(say ? [{ kind: "say" as const, id: seq(), text: say.slice(0, 3_000) }] : [])];
  }
  const input = (e.input && typeof e.input === "object" ? e.input : {}) as Record<string, unknown>;
  if (e.kind === "tool_start" && e.id) return [{ kind: "tool", id: e.id, tool: e.tool ?? "", label: toolLabel(e.tool ?? "", input, false), status: "running" }];
  if (e.kind === "tool_end" && e.id) {
    const detail = toolDetail(e.tool ?? "", input, e.result);
    return [{ kind: "update", id: e.id, status: e.ok ? "ok" : "error", label: toolLabel(e.tool ?? "", input, true, e.ok), detail, hasDetail: Boolean(detail) }];
  }
  if ((e.kind === "verify" || e.kind === "repair" || e.kind === "security") && e.text) return [{ kind: "check", id: seq(), text: e.text, ...(e.ok !== undefined ? { ok: e.ok } : {}) }];
  if (e.kind === "steer") return [{ kind: "check", id: seq(), text: "Applying your new message", ok: true }];
  if (e.kind === "model" && e.text) return [{ kind: "check", id: seq(), text: e.text }];
  return [];
}

/**
 * The timeline as saved with the task (DynamoDB items are limited to 400 KB): details are trimmed,
 * and if it's still too big, the details of reads and searches go first, then the oldest others.
 */
export function compactTimeline<T extends { kind: string; detail?: ToolDetail; tool?: string; text?: string }>(items: readonly T[], budget = 120_000): T[] {
  const trim = (d: ToolDetail): ToolDetail => {
    const t = (v: string | undefined, n: number) => (v && v.length > n ? `${v.slice(0, n)}\n…` : v);
    const c: ToolDetail = { ...d, code: t(d.code, 2_500), diff: t(d.diff, 2_500), output: t(d.output, 1_500), text: t(d.text, 800), command: t(d.command, 300), problems: d.problems?.slice(0, 6) };
    if (c.code !== d.code || c.diff !== d.diff || c.output !== d.output || c.text !== d.text) c.truncated = true;
    return Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined)) as ToolDetail;
  };
  // Build Board events keep their details on the event: trimmed the same way (their own fields stay).
  const trimEvent = (it: T): T => {
    const ev = (it as { event?: { details?: Record<string, unknown> } }).event;
    if (!ev?.details) return it;
    const { added, removed, created, deleted, steps, summary, approval, checkpointId, files, attempt, maxAttempts, httpStatus, request, viewport, screenshot, editedBy, exitCode, path, lang, ...rest } = ev.details;
    const keep = { added, removed, created, deleted, steps, summary, approval, checkpointId, files, attempt, maxAttempts, httpStatus, request, viewport, screenshot, editedBy, exitCode, path, lang };
    const t = trim(rest as ToolDetail);
    const text = typeof rest.text === "string" && rest.text.length > 2_000 ? `${rest.text.slice(0, 2_000)}\n…` : (rest.text as string | undefined);
    return { ...it, event: { ...ev, details: Object.fromEntries(Object.entries({ ...keep, ...t, text, ...(t.truncated || text !== rest.text ? { truncated: true } : {}) }).filter(([, v]) => v !== undefined)) } } as T;
  };
  const out = items.map((it) => ((it as { kind: string }).kind === "event" ? trimEvent(it) : it.detail ? { ...it, detail: trim(it.detail) } : { ...it, ...(it.text && it.text.length > 2_000 ? { text: `${it.text.slice(0, 2_000)}…` } : {}) }));
  let size = JSON.stringify(out).length;
  const order = [...out.keys()].sort((a, b) => {
    const cheap = (i: number) => (out[i]!.tool === "read_file" || out[i]!.tool === "search_files" || out[i]!.tool === "list_files" || (out[i] as { event?: { type?: string } }).event?.type === "thinking" ? 0 : 1);
    return cheap(a) - cheap(b) || a - b;
  });
  for (const i of order) {
    if (size <= budget) break;
    const it = out[i]!;
    const ev = (it as { event?: { type?: string; details?: Record<string, unknown> } }).event;
    if (ev?.details && ev.type !== "plan" && ev.type !== "summary" && ev.type !== "approval_request") {
      const { diff, code, output, text, problems, ...light } = ev.details;
      const heavy = JSON.stringify({ diff, code, output, text, problems }).length;
      if (heavy <= 2) continue;
      size -= heavy;
      out[i] = { ...it, event: { ...ev, details: { ...light, truncated: true } } } as T;
      continue;
    }
    if (!it.detail) continue;
    size -= JSON.stringify(it.detail).length;
    out[i] = { ...it, detail: undefined, hasDetail: false } as T;
  }
  return out;
}
