/**
 * Live check of "Build this plan": the chat shows only the short message, not the whole plan pasted
 * again, while the agent still builds that plan.
 *   STACK=CodaqLab npx tsx eval/build-plan-live.ts
 */
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqLab";
const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 500)}`}`);
  if (!ok) fail.push(n);
};

const h = new Harness(STACK);
try {
  await h.setup(15_000_000);
  const pid = await h.createProject("Build a plan");
  await h.generate(pid, "A one-page site for a Lekki yoga studio: class timetable, prices in naira, and a contact section.", { timeoutMs: 300_000, extra: { plan: true } });
  const planReply = (await h.generations(pid)).at(-1) ?? {};
  check("a plan came back", planReply.intent === "plan" && /Steps/i.test(String(planReply.message ?? "")), planReply.intent);

  const r = await h.generate(pid, "Build this plan.", { timeoutMs: 840_000, extra: { planFrom: planReply.generationId } });
  const built = (await h.generations(pid)).at(-1) ?? {};
  const code = Object.values((await h.project(pid)).files).join("\n");
  console.log(JSON.stringify({ error: r.error, prompt: built.prompt, mode: built.mode, files: built.files?.length, build: built.checks?.build?.status }));
  check("the chat shows only the short message", built.prompt === "Build this plan.", String(built.prompt ?? "").slice(0, 200));
  check("the agent built the app", built.mode === "agent" && (built.files?.length ?? 0) >= 3 && built.checks?.build?.status === "passed", { mode: built.mode, files: built.files?.length, build: built.checks?.build?.status });
  check("it built that plan (timetable, naira prices, contact)", /timetable|schedule/i.test(code) && /₦|NGN|naira/i.test(code) && /contact/i.test(code));

  const bad = await h.generate(pid, "Build this plan.", { timeoutMs: 60_000, extra: { planFrom: "not-a-real-plan" } });
  check("an unknown plan is refused clearly", bad.error?.code === "PLAN_NOT_FOUND", bad.error);
} catch (e) {
  check("no unexpected error", false, (e as Error).stack);
} finally {
  await h.teardown().catch(() => undefined);
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
