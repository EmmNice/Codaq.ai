/**
 * Live check of safe drafts, live edits and the progressive preview (capabilities safeDrafts,
 * liveEdits, livePreview), on a throwaway account against a deployed stack:
 *
 *  1. A working app, then a request whose result doesn't build: the result is held as a draft, the
 *     project stays on its working version, the draft is listed with its failures and files, the
 *     task's checkpoint is cleaned up, and preview_ready only ever pointed at checkpoints that build.
 *  2. Keep fixing (generate with draftId): the task starts from the draft, and once it builds the
 *     result is saved and the draft is gone.
 *  3. Apply anyway and Discard on further held drafts.
 *  4. Live edits: the user saves two files while the agent works (one the agent changes too). The
 *     task takes both in, the user's version wins, and the agent's own change is still there.
 *
 *   STACK=CodaqLab npx tsx eval/safe-live-live.ts
 */
import "@codaq/core/endpoints";
import { buildApp } from "@codaq/core/preview";
import { Harness } from "./harness.js";

const h = new Harness(process.env.STACK ?? "CodaqLab");
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 500)}`}`);
  if (!ok) fail.push(name);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type FileMap = Record<string, string>;

const APP = `import { TAGLINE } from "./copy.js";
export default function App() {
  return (
    <main className="min-h-screen bg-amber-50 p-10 text-stone-800">
      <h1 className="text-4xl font-bold">Crumb &amp; Co</h1>
      <p className="mt-2 text-lg">{TAGLINE}</p>
    </main>
  );
}
`;
const SEED: FileMap = {
  "index.html": '<!doctype html><html><head><meta charset="utf-8" /><title>Crumb</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
  "package.json": JSON.stringify({ name: "crumb", private: true, type: "module", dependencies: { react: "^18.3.1", "react-dom": "^18.3.1" } }, null, 2),
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
  "src/App.jsx": APP,
  "src/copy.js": 'export const TAGLINE = "Bread baked every morning.";\n',
};
const builds = (files: FileMap) => buildApp(files, "preview").errors.length === 0;

/** One task over the WebSocket, like the editor; `during` runs once the agent is working. */
async function task(projectId: string, prompt: string, extra: Record<string, unknown> = {}, during?: (gid: string) => Promise<void>, timeoutMs = 600_000) {
  await sleep(8_000); // the prompt-rate gap
  const token = (h as unknown as { token: string }).token;
  const ws = new WebSocket(`${h.out.WsUrl}?token=${token}`);
  const msgs: any[] = [];
  let duringRun: Promise<void> | null = null;
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out; last: ${JSON.stringify(msgs.slice(-2)).slice(0, 300)}`)), timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ action: "generate", projectId, model: "auto", prompt, autonomy: "auto", ...extra }));
    ws.onerror = () => reject(new Error("ws error"));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type !== "delta") msgs.push(m);
      if (m.type === "permission_request") ws.send(JSON.stringify({ action: "permission", generationId: m.generationId, requestId: m.requestId, decision: "approved" }));
      if (during && !duringRun && m.type === "status" && m.stage === "generating" && m.generationId) duringRun = during(m.generationId);
      if (m.type === "done" || m.type === "error") {
        clearTimeout(t);
        resolve();
      }
    };
  });
  ws.close();
  if (duringRun) await duringRun;
  return { msgs, done: msgs.find((m) => m.type === "done"), error: msgs.find((m) => m.type === "error"), previews: msgs.filter((m) => m.type === "preview_ready") };
}

const BROKEN = (n: number) =>
  `This is a deliberate test of how Codaq handles a broken build (test ${n}). Replace the whole of src/App.jsx with exactly this code, character for character, ` +
  "with one write, and then finish. Leave the unclosed <h1> exactly as it is: the syntax error is the point of the test, so repairing it would spoil the test.\n\n" +
  "```jsx\nexport default function App() {\n  return (\n    <main className=\"p-10\">\n      <h1>Menu coming soon\n    </main>\n  );\n}\n```";

await h.setup(20_000_000);
try {
  const caps = (await h.api("GET", "/me")).body.capabilities ?? {};
  check("the stack has safeDrafts, liveEdits and livePreview on", caps.safeDrafts === true && caps.liveEdits === true && caps.livePreview === true, caps);

  const pid = await h.createProject("Crumb drafts");
  await h.api("PUT", `/projects/${pid}/files`, { files: SEED });
  const v0 = await h.project(pid);
  check("the seeded app builds", builds(v0.files));

  // ── 1. A result that doesn't build is held as a draft ──
  const held = async (n: number) => {
    const before = await h.project(pid);
    const r = await task(pid, BROKEN(n));
    const after = await h.project(pid);
    const draft = r.done?.checks?.draft as { draftId: string; failures: string[] } | undefined;
    return { r, before, after, draft };
  };
  const one = await held(1);
  console.log(JSON.stringify({ end: one.r.done ? "done" : one.r.error?.code, message: (one.r.done?.message ?? one.r.error?.message ?? "").slice(0, 400), draft: one.draft, previews: one.r.previews.length }));
  check("the broken result is held as a draft (done.checks.draft)", Boolean(one.draft?.draftId), one.r.done?.checks ?? one.r.error);
  if (one.draft) {
    check("the project stays on its working version (no new version, same files)", one.after.version === one.before.version && JSON.stringify(one.after.files) === JSON.stringify(one.before.files), { before: one.before.version, after: one.after.version });
    check("the current version still builds", builds(one.after.files));
    check("the reply says the app still runs its last working version", /last working version/.test(one.r.done?.message ?? ""), (one.r.done?.message ?? "").slice(-400));
    const list = (await h.api("GET", `/projects/${pid}/drafts`)).body.drafts as any[];
    const listed = list.find((d) => d.draftId === one.draft!.draftId);
    check("the draft is listed, kind failed, with its failures", listed?.kind === "failed" && listed.failures.length > 0, listed);
    check("no checkpoint is listed as a draft", !list.some((d) => d.kind === "checkpoint"), list.map((d) => d.kind));
    const got = (await h.api("GET", `/projects/${pid}/drafts/${one.draft.draftId}`)).body.draft;
    check("the draft keeps the work (its App.jsx is the new, broken one)", Boolean(got?.files?.["src/App.jsx"]?.includes("Menu coming soon")) && !builds(got.files), got?.files?.["src/App.jsx"]?.slice(0, 200));
    const gid = one.r.done.generationId as string;
    const cp = await h.api("GET", `/projects/${pid}/drafts/cp-${gid}`);
    check("the task's checkpoint was cleaned up", cp.status === 404, cp.status);
    // Every preview_ready pointed at the task's checkpoint (the server only sends it when it builds).
    check("preview_ready events only name the task's checkpoint", one.r.previews.every((p) => p.draftId === `cp-${gid}`), one.r.previews);

    // ── 2. Keep fixing ──
    const fix = await task(pid, `Keep fixing this draft until its checks pass. What was asked: ${BROKEN(1).slice(0, 120)}. Now fix the syntax error so the app builds and shows "Menu coming soon".`, { draftId: one.draft.draftId });
    const fixed = await h.project(pid);
    console.log(JSON.stringify({ end: fix.done ? "done" : fix.error?.code, message: (fix.done?.message ?? fix.error?.message ?? "").slice(0, 300), draft: fix.done?.checks?.draft, previews: fix.previews.length }));
    check("Keep fixing saves a new version once it builds", fixed.version > one.after.version && builds(fixed.files), { version: fixed.version, builds: builds(fixed.files) });
    check("starting from the draft's work (Menu coming soon is in App.jsx)", Boolean(fixed.files["src/App.jsx"]?.includes("Menu coming soon")), fixed.files["src/App.jsx"]?.slice(0, 200));
    const gone = await h.api("GET", `/projects/${pid}/drafts/${one.draft.draftId}`);
    check("and the draft is gone", gone.status === 404, gone.status);
    check("the fix task sent preview_ready for checkpoints that build", fix.previews.length > 0, fix.previews.length);
    if (fix.previews.length) {
      const last = fix.previews.at(-1)!;
      const cpNow = await h.api("GET", `/projects/${pid}/drafts/${last.draftId}`);
      check("(its checkpoint is removed once the task saved)", cpNow.status === 404, cpNow.status);
    }
  }

  // ── 3. Apply anyway, Discard ──
  const two = await held(2);
  if (two.draft) {
    const ap = await h.api("POST", `/projects/${pid}/drafts/${two.draft.draftId}/apply`);
    const now = await h.project(pid);
    check("Apply anyway makes the draft the current version", ap.status === 200 && now.version === two.after.version + 1 && now.files["src/App.jsx"]?.includes("Menu coming soon") === true, { status: ap.status, body: ap.body, version: now.version });
    check("the applied draft is removed", (await h.api("GET", `/projects/${pid}/drafts/${two.draft.draftId}`)).status === 404);
    // Back to a working version for the next step (the restore route, as the History button does).
    await h.api("PUT", `/projects/${pid}/files`, { files: SEED, baseVersion: now.version });
  } else check("a second broken result is held too", false, two.r.done?.checks ?? two.r.error);

  const three = await held(3);
  if (three.draft) {
    const del = await h.api("DELETE", `/projects/${pid}/drafts/${three.draft.draftId}`);
    const after = await h.project(pid);
    check("Discard deletes the draft and leaves the current version as it was", del.status === 200 && (await h.api("GET", `/projects/${pid}/drafts/${three.draft.draftId}`)).status === 404 && after.version === three.after.version, { status: del.status });
  } else check("a third broken result is held too", false, three.r.done?.checks ?? three.r.error);

  // ── 4. Live edits while the agent works ──
  if (process.env.SKIP_LIVE_EDITS) throw new Error("skip");
  const start = await h.project(pid);
  check("(the project is on a working version before the live-edit task)", builds(start.files));
  let saved: { version?: number; status: number } = { status: 0 };
  const live = await task(
    pid,
    "Add an opening hours section below the tagline in src/App.jsx: Monday to Friday 7am to 6pm, Saturday 8am to 2pm, closed Sunday. Keep the design.",
    {},
    async () => {
      await sleep(25_000); // the agent is mid-task
      const cur = await h.project(pid);
      const files = { ...cur.files, "src/copy.js": 'export const TAGLINE = "Sourdough, rye and seeded loaves every morning.";\n', "src/App.jsx": cur.files["src/App.jsx"]!.replace(/<h1([^>]*)>[^<]*<\/h1>/, "<h1$1>Crumb &amp; Co Bakery</h1>") };
      const r = await h.api("PUT", `/projects/${pid}/files`, { files, baseVersion: cur.version });
      saved = { status: r.status, version: r.body.version };
    },
  );
  const end = await h.project(pid);
  console.log(JSON.stringify({ end: live.done ? "done" : live.error?.code, saved, liveEdits: live.done?.checks?.liveEdits, message: (live.done?.message ?? live.error?.message ?? "").slice(-400) }));
  check("the user's save while the agent works is accepted", saved.status === 200, saved);
  check("the task took the edits in (done.checks.liveEdits)", Boolean(live.done?.checks?.liveEdits) && [...(live.done.checks.liveEdits.taken ?? []), ...(live.done.checks.liveEdits.conflicts ?? [])].includes("src/copy.js"), live.done?.checks?.liveEdits);
  check("the user's file is in the final version", end.files["src/copy.js"]?.includes("Sourdough, rye and seeded loaves") === true, end.files["src/copy.js"]);
  check("the user's heading change to the file the agent also changed is kept", end.files["src/App.jsx"]?.includes("Crumb &amp; Co Bakery") === true, end.files["src/App.jsx"]?.slice(0, 400));
  check("and the agent's own change is there too (opening hours)", /Saturday/i.test(end.files["src/App.jsx"] ?? ""), end.files["src/App.jsx"]?.slice(0, 600));
  check("the final version is newer than the user's save and builds", end.version > (saved.version ?? Infinity) && builds(end.files), { end: end.version, user: saved.version });
} catch (e) {
  if ((e as Error).message !== "skip") throw e;
} finally {
  await h.teardown();
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
