/**
 * Live check that work survives an interrupted task and "Continue" picks it up (customers saw
 * Codaq start afresh after a Stop, a dropped connection or running out of credit):
 *   1. A build is stopped mid-way: what it wrote is saved as a version and the reply says so.
 *   2. "Continue" runs in the agent with the saved files, carries on instead of rewriting them,
 *      and ends with a working build.
 *   STACK=CodaqLab npx tsx eval/resume-live.ts
 */
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqLab";
const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 600)}`}`);
  if (!ok) fail.push(n);
};

const h = new Harness(STACK);
try {
  await h.setup(15_000_000);
  const pid = await h.createProject("Resume after stop");
  const before = (await h.project(pid)).version;
  // 1. Stop a multi-page build after it has had time to write files.
  const r1 = await h.generate(pid, "Build a website for a Lagos bakery: home page with a hero and today's bakes, a menu page with prices in naira, an order form page, and a contact page with opening hours. Use react-router.", { timeoutMs: 600_000, stopAfterMs: 150_000 });
  const g1 = (await h.generations(pid)).at(-1) ?? {};
  const p1 = await h.project(pid);
  const part1Files = Object.keys(p1.files);
  console.log("1:", JSON.stringify({ error: r1.error, stopped: g1.stopped ?? r1.done?.stopped, version: p1.version, files: part1Files, msg: String(g1.message ?? r1.error?.message ?? "").slice(0, 300) }));
  check("1: the stopped task's work is saved as a new version", p1.version > before && part1Files.length > 0, { before, after: p1.version, files: part1Files.length });
  check("1: the reply says it's saved and how to continue", /saved as version \d+/.test(String(g1.message ?? "")) && /continue/i.test(String(g1.message ?? "")), String(g1.message ?? "").slice(0, 300));

  // 2. Continue.
  const r2 = await h.generate(pid, "Continue", { timeoutMs: 840_000 });
  const g2 = (await h.generations(pid)).at(-1) ?? {};
  const p2 = await h.project(pid);
  const tools = ((g2.timeline ?? []) as { kind: string; tool?: string; label?: string }[]).filter((t) => t.kind === "tool");
  const rewrote = part1Files.filter((f) => tools.some((t) => t.tool === "write_file" && t.label === `Wrote ${f.split("/").pop()}`));
  console.log("2:", JSON.stringify({ error: r2.error, mode: g2.mode, intent: g2.intent, build: g2.checks?.build?.status, rewrote, used: tools.map((t) => t.tool).slice(0, 30), msg: String(g2.message ?? "").slice(0, 300) }));
  check("2: Continue ran the agent", g2.mode === "agent", { mode: g2.mode, intent: g2.intent });
  check("2: it carried on instead of rewriting the saved files (at most a third rewritten whole)", rewrote.length <= Math.ceil(part1Files.length / 3), { rewrote, of: part1Files.length });
  check("2: the files from before are still there", part1Files.every((f) => f in p2.files), part1Files.filter((f) => !(f in p2.files)));
  check("2: the build passes", g2.checks?.build?.status === "passed", g2.checks?.build);
} catch (e) {
  check("no unexpected error", false, (e as Error).stack);
} finally {
  await h.teardown().catch(() => undefined);
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
