/**
 * Does the Build Board make builds slower or dearer? The same request, autonomous, with the board
 * off and on, in two fresh projects: parts, time, credit, tool calls and the final checks.
 *   STACK=CodaqLab npx tsx eval/board-cost-live.ts
 */
import { boardFromTimeline } from "@codaq/core";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqLab";
const PROMPT = process.env.PROMPT ?? "Build me an app where people log in and view pictures.";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const h = new Harness(STACK);
const rows: Record<string, unknown>[] = [];
try {
  await h.setup(200_000_000);
  for (const board of [false, true]) {
    const pid = await h.createProject(board ? "Board on" : "Board off");
    const t0 = Date.now();
    await h.generate(pid, PROMPT, { timeoutMs: 1_500_000, extra: { autonomy: "auto", ...(board ? { board: true } : {}) } });
    for (let i = 0; i < 150 && (await h.api("GET", `/projects/${pid}`)).body.active; i++) await sleep(10_000);
    const gens = await h.generations(pid);
    const last = gens.at(-1) ?? {};
    const b = boardFromTimeline(gens.flatMap((g: any) => g.timeline ?? []));
    rows.push({
      board,
      parts: gens.length,
      seconds: Math.round((Date.now() - t0) / 1000),
      usd: (gens.reduce((s: number, g: any) => s + (g.chargedMicro ?? 0), 0) / 1e6).toFixed(2),
      stopped: gens.map((g: any) => g.stopped ?? "finished").join(","),
      build: last.checks?.build?.status,
      verified: last.checks?.verification?.ok,
      plan: b ? `${b.counts.done}/${b.counts.total}` : "-",
      tested: b?.summary?.details?.summary?.tested.length ?? "-",
    });
    console.log(JSON.stringify(rows.at(-1)));
  }
} finally {
  await h.teardown().catch(() => undefined);
}
console.table(rows);
