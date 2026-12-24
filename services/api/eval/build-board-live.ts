/**
 * The Build Board, live, the way a customer uses it on the phone or the web:
 *   "Build me an app where people log in and view pictures." (Ask first, board on)
 * While it builds, the test acts like the user: adds a step to the plan, sends "Use Google login
 * instead", pauses and resumes, opens a second editor mid-build (refresh), approves what's asked
 * and answers questions. Afterwards: the saved board (replay), the summary card, "Revert to here"
 * and "Reject this change" on the finished build.
 *   STACK=CodaqLab npx tsx eval/build-board-live.ts
 */
import { boardFromTimeline, buildBoard, type BuildEvent } from "@codaq/core";
import { Harness } from "./harness.js";
import { writeFileSync } from "node:fs";
import { artifact } from "./artifacts.js";

const STACK = process.env.STACK ?? "CodaqLab";
const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 600)}`}`);
  if (!ok) fail.push(n);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FILLER = /^(great|perfect|excellent|awesome|amazing|sure)\b[!.,]/i;

const h = new Harness(STACK);
try {
  await h.setup(200_000_000);
  const me = await h.api("GET", "/me");
  check("the stage turns the Build Board on (/me capabilities.buildBoard)", me.body.capabilities?.buildBoard === true, me.body.capabilities);
  const pid = await h.createProject("Picture club");

  const live: BuildEvent[] = [];
  let generationId = "";
  let planEdited = false;
  let steered = false;
  let pausedAt = 0;
  let resumedAt = 0;
  let followerChecked = false;
  let followerEvents = 0;
  let liveAtFollow = 0;
  const acks = new Set<string>();
  const t0 = Date.now();

  const received = await h.converse(
    pid,
    "Build me an app where people log in and view pictures.",
    (m, reply) => {
      if (m.generationId && !generationId) generationId = m.generationId;
      if (m.type === "steer_ack") for (const id of m.ids ?? []) acks.add(id);
      if (m.type === "permission_request") reply({ action: "permission", generationId: m.generationId, requestId: m.requestId, decision: "approved" });
      if (m.type === "secret_request") reply({ action: "secret", generationId: m.generationId, requestId: m.requestId, value: null });
      if (m.type === "question") reply({ action: "steer", generationId: m.generationId, clientId: `ans${Date.now()}`, text: m.options?.[0] ?? "Use the most sensible option." });
      if (m.type !== "step" || m.step?.kind !== "event") return;
      const e = m.step.event as BuildEvent;
      live.push(e);
      const board = buildBoard(live);
      // 1. The user adds a step as soon as the plan shows up.
      if (!planEdited && board.plan.length >= 2 && board.plan.some((s) => s.status === "running")) {
        planEdited = true;
        const steps = [...board.plan.map((s) => ({ id: s.id, title: s.title })), { title: "Add a short About page that explains the app" }];
        reply({ action: "board", generationId, clientId: "plan-edit-1", control: { op: "plan", steps } });
        console.log(`  ${Math.round((Date.now() - t0) / 1000)}s plan edited (+About page)`);
      }
      // 2. A change of mind mid-build.
      if (planEdited && !steered && e.type === "file_edit" && e.status === "done") {
        steered = true;
        reply({ action: "steer", generationId, clientId: "steer-google", text: "Use Google login instead of email and password." });
        console.log(`  ${Math.round((Date.now() - t0) / 1000)}s steered: Google login`);
      }
      // 3. Pause after the first checkpoint, resume 45 s later.
      if (!pausedAt && e.type === "checkpoint") {
        pausedAt = Date.now();
        reply({ action: "board", generationId, clientId: "pause-1", control: { op: "pause" } });
        console.log(`  ${Math.round((Date.now() - t0) / 1000)}s paused`);
        setTimeout(() => {
          resumedAt = Date.now();
          reply({ action: "board", generationId, clientId: "resume-1", control: { op: "resume" } });
          console.log(`  ${Math.round((Date.now() - t0) / 1000)}s resumed`);
        }, 45_000);
      }
      // 4. A second editor opens mid-build (a refresh): it gets the board so far.
      if (!followerChecked && live.length >= 40) {
        followerChecked = true;
        liveAtFollow = new Set(live.map((x) => x.id)).size;
        const sock = h.openSocket();
        sock.onopen = () => sock.send(JSON.stringify({ action: "subscribe", projectId: pid }));
        sock.onmessage = (ev) => {
          const r = JSON.parse(String(ev.data));
          if (r.type === "resume") {
            followerEvents = new Set((r.timeline ?? []).filter((i: { kind: string }) => i.kind === "event").map((i: { id: string }) => i.id)).size;
            sock.close();
          }
        };
      }
    },
    { autonomy: "ask", timeoutMs: 1_700_000, extra: { board: true } },
  );
  let done = received.find((m) => m.type === "done");
  console.log(`  ${Math.round((Date.now() - t0) / 1000)}s part 1 finished: ${done ? `done${done.continues ? " (continues)" : ""}` : JSON.stringify(received.at(-1)).slice(0, 200)}`);
  // A long task carries on in further parts: follow them like the editor does (subscribe).
  while (done?.continues) {
    await sleep(5_000);
    done = await new Promise<any>((resolve) => {
      const sock = h.openSocket();
      const t = setTimeout(() => (sock.close(), resolve(null)), 1_200_000);
      sock.onopen = () => sock.send(JSON.stringify({ action: "subscribe", projectId: pid }));
      sock.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data));
        if (m.type === "resume") for (const i of m.timeline ?? []) if (i.kind === "event") live.push(i.event);
        if (m.type === "step" && m.step?.kind === "event") live.push(m.step.event);
        if (m.type === "idle" || m.type === "done" || m.type === "error") {
          clearTimeout(t);
          sock.close();
          resolve(m.type === "idle" ? { type: "done" } : m);
        }
      };
    });
    console.log(`  ${Math.round((Date.now() - t0) / 1000)}s next part finished: ${done?.type ?? "timeout"}${done?.continues ? " (continues)" : ""}`);
  }
  for (let i = 0; i < 120 && (await h.api("GET", `/projects/${pid}`)).body.active; i++) await sleep(10_000);

  // ── The live stream ──
  const types = new Set(live.map((e) => e.type));
  check("live: typed events arrived (plan, file_edit, command or tests, checkpoint, summary)", ["plan", "file_edit", "checkpoint", "summary"].every((t) => types.has(t as never)) && (types.has("command") || types.has("browser_test") || types.has("api_test")), [...types]);
  check("live: every event has id, run_id, type, status, timestamp", live.every((e) => e.id && e.run_id && e.type && e.status && e.timestamp));
  check("live: work is grouped under plan steps", live.filter((e) => e.step_id).length >= 5, live.filter((e) => e.step_id).length);
  const narration = live.filter((e) => e.type === "thinking" && e.id.startsWith("n")).map((e) => e.title);
  check("live: no filler openers in narration", !narration.some((n) => FILLER.test(n)), narration.filter((n) => FILLER.test(n)));
  // The live record is written about once a second, so a refresh may miss the last moment's events.
  check("live: a second editor mid-build gets the board so far", followerEvents >= liveAtFollow - 3, { followerEvents, liveAtFollow });
  check("steering: the plan edit, pause and resume were acknowledged", ["plan-edit-1", "pause-1", "resume-1"].every((id) => acks.has(id)), [...acks]);
  if (pausedAt && resumedAt) {
    const started = live.filter((e) => e.id.startsWith("t-") && e.status === "running" && Date.parse(e.timestamp) > pausedAt + 30_000 && Date.parse(e.timestamp) < resumedAt);
    check("pause: no new tool started while paused (after the step in flight)", started.length === 0, started.map((e) => e.title));
    check("pause: the board showed it", live.some((e) => e.id.startsWith("pause-") && e.status === "pending"));
  } else check("pause: happened", false, { pausedAt, resumedAt });

  // ── Saved and replayable ──
  const gens = await h.generations(pid);
  const all = gens.flatMap((g: any) => g.timeline ?? []);
  const saved = boardFromTimeline(all);
  check("saved: the board is rebuilt from the saved task (survives a refresh, replayable)", Boolean(saved && saved.events.length >= 10), saved?.events.length);
  if (saved) {
    console.log(`  plan: ${saved.plan.map((s) => `[${s.status}] ${s.title}`).join(" | ")}`);
    check("plan: the user's added step is in the plan", saved.plan.some((s) => /about/i.test(s.title)), saved.plan.map((s) => s.title));
    check("plan: every step ended done/skipped (or honestly failed), none left running", saved.plan.every((s) => s.status !== "running" && s.status !== "pending"), saved.plan.map((s) => s.status));
    const s = saved.summary?.details?.summary;
    check("summary: card with what was built and what was tested", Boolean(s && s.built.length && s.tested.length), s);
    check("summary: has manual checks or limitations", Boolean(s && (s.manual.length || s.limitations.length)), s && { manual: s.manual, limitations: s.limitations });
    const errors = saved.events.filter((e) => e.type === "error");
    check("errors: carry their try count (n/3) and never exceed 3", errors.every((e) => (e.details?.attempt ?? 0) <= 3 && /Retrying \(\d\/3\)|Failed 3 times|Final checks/.test(e.title)), errors.map((e) => e.title));
    const files = (await h.project(pid)).files;
    const code = Object.values(files).join("\n");
    check("steering: Google login is in the app", /google/i.test(code), Object.keys(files));
    check("plan edit: an About page exists", /about/i.test(Object.keys(files).join(" ")) || /path=["']\/about/i.test(code));

    // ── After the build: Revert to here, Reject this change ──
    const cp = saved.checkpoints[0]?.details?.checkpointId;
    const before = (await h.project(pid)).version;
    if (cp) {
      const r = await h.api("POST", `/projects/${pid}/checkpoints/${cp}/restore`);
      check("revert to here: restores the checkpoint as a new version", r.status === 200 && r.body.version === before + 1, r);
    } else check("revert to here: a checkpoint exists", false);
    const last = [...gens].reverse().find((g: any) => g.version);
    const edit = saved.events.find((e) => e.type === "file_edit" && e.status === "done" && e.details?.path);
    if (edit && last?.version) {
      const r = await h.api("POST", `/projects/${pid}/revert-file`, { path: edit.details!.path, version: last.version });
      check("reject this change (after the build): the file goes back, as a new version", r.status === 200, r);
    }
    writeFileSync(artifact("build-board", `board-${STACK}.json`), JSON.stringify({ plan: saved.plan, summary: saved.summary, events: saved.events.map((e) => ({ id: e.id, step: e.step_id, type: e.type, status: e.status, title: e.title })) }, null, 2));
  }
  const charged = gens.reduce((sum: number, g: any) => sum + (g.chargedMicro ?? 0), 0) / 1e6;
  console.log(`  parts: ${gens.map((g: any) => `${g.stopped ?? "finished"} (${g.checks?.toolCalls ?? "?"} tools)`).join(", ")}`);
  console.log(`  ${gens.length} part(s), $${charged.toFixed(2)}, ${Math.round((Date.now() - t0) / 1000)}s`);
} catch (e) {
  check("no unexpected error", false, (e as Error).stack);
} finally {
  await h.teardown().catch(() => undefined);
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
