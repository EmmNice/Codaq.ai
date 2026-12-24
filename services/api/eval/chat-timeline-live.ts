/**
 * Live check of the task timeline in the chat (web and mobile draw the same `step` feed):
 *  - a build streams narration, reasoning and tool rows (running → done, with code/diff/output),
 *    and never the agent's own plan,
 *  - a returning editor gets the timeline so far; the saved task keeps it,
 *  - the reply is a Markdown summary, not narration like "Now let me create the Contact page:",
 *  - Stop is acknowledged at once and really stops the task.
 *
 *   STACK=CodaqLab npx tsx eval/chat-timeline-live.ts
 */
import { applyStep, groupTimeline, type TimelineItem } from "@codaq/core";
import { Harness } from "./harness.js";

const h = new Harness(process.env.STACK ?? "CodaqLab");
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 400)}`}`);
  if (!ok) fail.push(name);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function open(): Promise<{ ws: WebSocket; msgs: any[]; wait: (pred: (m: any) => boolean, ms: number) => Promise<any> }> {
  const token = (h as unknown as { token: string }).token;
  const ws = new WebSocket(`${h.out.WsUrl}?token=${token}`);
  const msgs: any[] = [];
  const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    msgs.push(m);
    if (m.type === "permission_request") ws.send(JSON.stringify({ action: "permission", generationId: m.generationId, requestId: m.requestId, decision: "approved" }));
    for (const w of [...waiters])
      if (w.pred(m)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(m);
      }
  };
  const wait = (pred: (m: any) => boolean, ms: number) =>
    new Promise<any>((resolve, reject) => {
      const found = msgs.find(pred);
      if (found) return resolve(found);
      const t = setTimeout(() => reject(new Error(`timed out; last: ${JSON.stringify(msgs.slice(-2)).slice(0, 300)}`)), ms);
      waiters.push({ pred, resolve: (m) => (clearTimeout(t), resolve(m)) });
    });
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve({ ws, msgs, wait });
    ws.onerror = () => reject(new Error("ws error"));
  });
}

await h.setup(8_000_000);
try {
  // ── A build ──
  const pid = await h.createProject("Chat timeline");
  const a = await open();
  a.ws.send(JSON.stringify({ action: "generate", projectId: pid, model: "auto", prompt: "Build a small tip calculator: bill amount, tip percent buttons (10/15/20), and the total per person for a number of people.", autonomy: "auto" }));
  const status = await a.wait((m) => m.type === "status" && m.stage === "generating", 90_000);
  const gid = status.generationId as string;
  check("the build runs as an agent task", status.mode === "agent", status);
  await a.wait((m) => m.type === "step" && m.step.kind === "update" && m.step.status === "ok", 240_000);
  await sleep(10_000);

  // A returning editor (phone reopened) gets the timeline so far.
  const b = await open();
  b.ws.send(JSON.stringify({ action: "subscribe", projectId: pid }));
  const resume = await b.wait((m) => m.type === "resume" || m.type === "idle", 30_000);
  check("a returning editor gets the timeline so far", resume.type === "resume" && Array.isArray(resume.timeline) && resume.timeline.length > 0, { type: resume.type, n: resume.timeline?.length });
  check("the resume message stays well below the WebSocket limit", JSON.stringify(resume).length < 110_000, JSON.stringify(resume).length);
  b.ws.close();

  const done = await a.wait((m) => (m.type === "done" || m.type === "error") && m.generationId === gid, 1_200_000);
  check("the build finishes", done.type === "done", done.type === "error" ? done : undefined);
  const steps = a.msgs.filter((m) => m.type === "step" && m.generationId === gid).map((m) => m.step);
  let tl: TimelineItem[] = [];
  for (const s of steps) tl = applyStep(tl, s);
  const tools = tl.filter((x): x is Extract<TimelineItem, { kind: "tool" }> => x.kind === "tool");
  const says = tl.filter((x) => x.kind === "say");
  check("step messages stream while it works", steps.length > 5, steps.length);
  check("tool rows end done or failed (none stuck running)", tools.length > 0 && tools.every((t) => t.status !== "running"), tools.filter((t) => t.status === "running").map((t) => t.label));
  check("tool rows have plain labels", tools.every((t) => t.label && !/^(Working|Done)$/.test(t.label)), tools.slice(0, 8).map((t) => t.label));
  check("written files open to their code", tools.some((t) => t.tool === "write_file" && t.detail?.code), tools.filter((t) => t.tool === "write_file").length);
  const ran = tools.find((t) => t.detail?.command);
  check("commands open to the command and its output", !ran || Boolean(ran.detail?.output !== undefined || ran.detail?.exitCode !== undefined), ran?.detail);
  check("the agent narrates between steps", says.length >= 1, says.slice(0, 3));
  check("the agent's own plan is never shown", !tl.some((x) => "text" in x && /<plan>|<\/plan>|<summary>/i.test(x.text)), undefined);
  check("work is grouped into Thought + Tools cards", groupTimeline(tl).some((x) => x.type === "work" && x.tools > 0));
  check("each step message is small", Math.max(...a.msgs.filter((m) => m.type === "step").map((m) => JSON.stringify(m).length)) < 30_000);

  const gens = await h.generations(pid);
  const g = gens.find((x: any) => x.generationId === gid);
  check("the saved task keeps its timeline", Array.isArray(g?.timeline) && g.timeline.length >= Math.min(tl.length, 10), g?.timeline?.length);
  const msg = String(g?.message ?? "");
  check("the reply is a summary, not narration", msg.length > 40 && !/^(now )?let me\b/i.test(msg.trim()) && !/:\s*$/.test(msg.trim()), msg.slice(0, 200));
  console.log(`\nReply:\n${msg.slice(0, 900)}\n`);
  a.ws.close();
  await sleep(5_000);

  // ── Stop ──
  const c = await open();
  c.ws.send(JSON.stringify({ action: "generate", projectId: pid, model: "auto", prompt: "Add a history page that lists past calculations, saved in the browser, with a clear button.", autonomy: "auto" }));
  const st = await c.wait((m) => m.type === "status" && m.stage === "generating", 90_000);
  await c.wait((m) => m.type === "step", 120_000);
  const sentAt = Date.now();
  c.ws.send(JSON.stringify({ action: "stop", generationId: st.generationId }));
  const ack = await c.wait((m) => m.type === "stop_ack" && m.generationId === st.generationId, 15_000).catch(() => null);
  check("Stop is acknowledged at once", Boolean(ack), { ms: Date.now() - sentAt });
  const end = await c.wait((m) => (m.type === "done" || m.type === "error") && m.generationId === st.generationId, 120_000).catch(() => null);
  check("Stop really stops the task (within 60s)", Boolean(end) && Date.now() - sentAt < 60_000, { ms: Date.now() - sentAt, type: end?.type, stopped: end?.stopped });
  const gs = (await h.generations(pid)).find((x: any) => x.generationId === st.generationId);
  check("the stopped task is marked stopped by you", gs?.stopped === "user", gs?.stopped);
  await sleep(20_000);
  check("nothing starts again after Stop", !(await h.api("GET", `/projects/${pid}`)).body.active);
  c.ws.close();
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
