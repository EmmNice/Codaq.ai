/**
 * Live check on Lab of the chat-UX changes on a paid Claude task:
 *  - a new build on a Claude model streams reasoning ("think" steps) → the "Thought" card
 *    (extendedThinking is a server-side capability, so it's verified by behaviour, not /me),
 *  - the final summary is short and plain (no "What was built / Verified working / ✓" report,
 *    no "production-ready" / publish nagging).
 *  - Plan mode: a greeting gets a plain reply (chat), a build request gets a plan.
 *
 *   STACK=CodaqLab npx tsx eval/chat-ux-live.ts
 */
import { Harness } from "./harness.js";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";

const h = new Harness(process.env.STACK ?? "CodaqLab");
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 500)}`}`);
  if (!ok) fail.push(name);
};

/** Run a task, collecting steps + the done/error even if the socket times out mid-run. */
async function run(projectId: string, prompt: string, opts: { model?: string; plan?: boolean } = {}) {
  const steps: { kind: string; text?: string }[] = [];
  let done: { message?: string; intent?: string; checks?: unknown } | undefined;
  let error: { code?: string; message?: string } | undefined;
  try {
    await h.converse(
      projectId,
      prompt,
      (m: Record<string, any>) => {
        if (m.type === "step" && m.step?.kind) steps.push({ kind: m.step.kind, text: m.step.text });
        if (m.type === "done") done = m;
        if (m.type === "error") error = m;
      },
      { model: opts.model ?? "auto", autonomy: "auto", timeoutMs: 850_000, ...(opts.plan ? ({ extra: { plan: true } } as never) : {}) },
    );
  } catch (e) {
    console.log(`  (socket ended: ${(e as Error).message.slice(0, 80)})`);
  }
  return { steps, done, error };
}

await h.setup(20_000_000);
try {
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": "SCALE" } }));

  // ── A new build on Claude: thinking + concise, honest summary ──
  const pid = await h.createProject("Chat UX");
  const buildPrompt = "Build a minimal one-page coming-soon site for a coffee shop: a centered wordmark, a one-line tagline, and an email signup box. Keep it simple and tasteful.";
  let r = await run(pid, buildPrompt, { model: "claude-sonnet-4-6" });
  for (let i = 0; i < 4 && r.error?.code === "CAPACITY"; i++) {
    console.log(`  (Bedrock at capacity, retrying in 60s — attempt ${i + 2})`);
    await new Promise((res) => setTimeout(res, 60_000));
    r = await run(pid, buildPrompt, { model: "claude-sonnet-4-6" });
  }
  const thinks = r.steps.filter((s) => s.kind === "think");
  const summary = (r.done?.message ?? "").trim();
  console.log(JSON.stringify({ end: r.done ? "done" : r.error?.code, thinkSteps: thinks.length, toolSteps: r.steps.filter((s) => s.kind === "tool").length, summaryLen: summary.length }));
  if (thinks[0]) console.log("FIRST THOUGHT >>>", (thinks[0].text ?? "").slice(0, 200), "<<<");
  console.log("SUMMARY >>>", summary.slice(0, 800), "<<<");

  check("reasoning streamed as 'think' steps → the Thought card (paid + Claude)", thinks.length > 0, { thinks: thinks.length });
  if (r.done) {
    const report = /what was built|verified working|still to do|^\s*[✓✅]/im.test(summary);
    const overclaim = /\b(production[- ]ready|ready to (publish|deploy|ship)|fully (working|functional)|can be published|is complete|all done)\b/i.test(summary);
    const publishNag = /\b(hit|click|press) (the )?publish\b|you can publish|ready to go live/i.test(summary);
    check("summary is NOT a checklist/report", !report, summary.slice(0, 300));
    check("summary does NOT over-claim done/production-ready", !overclaim, summary.slice(0, 300));
    check("summary does NOT nag about publishing", !publishNag, summary.slice(0, 300));
    check("summary is short (a few sentences)", summary.length > 0 && summary.length <= 700, { len: summary.length });
  } else check("the build produced a summary (didn't error)", false, r.error);

  // ── Plan mode: a greeting is a plain reply, not a plan/Build ──
  const greet = await h.generate(pid, "Hello", { extra: { plan: true } });
  console.log(JSON.stringify({ greetIntent: greet.done?.intent, greetMsg: (greet.done?.message ?? "").slice(0, 160) }));
  check("a greeting in Plan mode is a plain chat reply, not a plan card", Boolean(greet.done) && greet.done.intent !== "plan", { intent: greet.done?.intent });

  // ── Plan mode: a real build request becomes a plan ──
  const plan = await h.generate(pid, "Add a page that lists our coffee menu with prices", { extra: { plan: true } });
  check("a build request in Plan mode becomes a plan (Build button)", plan.done?.intent === "plan", { intent: plan.done?.intent });
} finally {
  await h.teardown();
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
