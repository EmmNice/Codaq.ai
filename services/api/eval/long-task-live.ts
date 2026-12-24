/**
 * Live check of long tasks (capability "longTasks"): a build that runs out of time carries on in a
 * fresh worker from a hand-off, and the editor's own socket follows it without doing anything.
 *
 *   STACK=CodaqLab npx tsx eval/long-task-live.ts
 *
 * The throwaway test account gets a short time limit per part (TEST_PART_SECONDS, default 180;
 * worker/generate.ts honours it only for SES-simulator test accounts), so this runs safely on
 * production: nobody else's tasks change. LONG_PROMPT / LONG_SEED (a JSON file of project files)
 * pick the task; LONG_KIND names it in the output.
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqLab";
const TEST_PART_MS = Number(process.env.TEST_PART_SECONDS ?? 180) * 1000;
const SEED = process.env.LONG_SEED ? JSON.parse((await import("node:fs")).readFileSync(process.env.LONG_SEED, "utf8")) : undefined;
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const h = new Harness(STACK);
const token = () => (h as unknown as { token: string }).token;
let fail = 0;
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 400)}`}`);
  if (!ok) fail++;
};

/** One socket, like an open editor: follows resume messages to the next part until a final done. */
async function build(projectId: string, prompt: string) {
  const ws = new WebSocket(`${h.out.WsUrl}?token=${token()}`);
  const seen: any[] = [];
  return new Promise<any[]>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout; last ${JSON.stringify(seen.slice(-2)).slice(0, 300)}`)), 40 * 60_000);
    ws.onopen = () => ws.send(JSON.stringify({ action: "generate", projectId, model: "auto", prompt, autonomy: "auto" }));
    ws.onerror = () => reject(new Error("ws error"));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type !== "delta") seen.push(m);
      // LONG_STOP: press Stop the moment part 1 hands off (the Stop names the part that just ended).
      if (process.env.LONG_STOP && m.type === "done" && m.continues) ws.send(JSON.stringify({ action: "stop", generationId: m.generationId }));
      if (m.type === "permission_request") ws.send(JSON.stringify({ action: "permission", generationId: m.generationId, requestId: m.requestId, decision: "approved" }));
      if ((m.type === "done" && !m.continues) || m.type === "error") {
        clearTimeout(t);
        ws.close();
        resolve(seen);
      }
    };
  });
}

await h.setup(30_000_000);
const started = Date.now();
try {
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET testPartMs = :t", ExpressionAttributeValues: { ":t": TEST_PART_MS } }));
  const pid = await h.createProject(`long task ${process.env.LONG_KIND ?? "build"}`, SEED);
  const msgs = await build(
    pid,
    process.env.LONG_PROMPT ?? "Build a complete multi-page admin dashboard for a logistics company: a responsive sidebar layout, an overview page with KPI cards and three charts, a shipments table with sorting, filtering and pagination, a drivers page with profiles, a customers page, and a settings page. Use realistic sample data.",
  );
  const minutes = ((Date.now() - started) / 60_000).toFixed(1);
  const dones = msgs.filter((m) => m.type === "done");
  const resumes = msgs.filter((m) => m.type === "resume");
  const err = msgs.find((m) => m.type === "error");
  const gens = (
    await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :g)", ExpressionAttributeValues: { ":p": `PROJECT#${pid}`, ":g": "GEN#" } }))
  ).Items!.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const { files } = await h.project(pid);
  console.log(`  ${minutes} min, ${gens.length} part(s):`);
  for (const g of gens) console.log(`   part ${g.part ?? 1}: stopped=${g.stopped ?? "-"} files=${(g.files ?? []).length} charged=$${(Number(g.chargedMicro) / 1e6).toFixed(3)} calls=${g.modelCalls} v${g.version} continuedAs=${g.continuedAs ?? "-"}`);
  console.log("  final message:", String(dones.at(-1)?.message ?? err?.message ?? "").replace(/\n/g, " ").slice(0, 500));

  if (process.env.LONG_STOP) {
    // Either part 2 sees the Stop before it starts, or within its first steps (then it saves nothing).
    const p2 = gens[1];
    check("Stop during the hand-off stopped the task (part 2 saved nothing)", (err?.code === "STOPPED" && gens.length === 1) || (gens.length === 2 && p2?.stopped === "user" && p2?.version === undefined), { err: err?.code, parts: gens.length, p2: p2 && { stopped: p2.stopped, version: p2.version, ms: p2.latencyMs } });
    check("part 1's work is kept", (gens[0]?.files ?? []).length > 0 && (gens[0]?.files ?? []).every((f: string) => f in files), (gens[0]?.files ?? []).length);
    const resv = await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: `RESV#${gens[0]?.generationId}` } }));
    check("nothing left reserved", !resv.Item, Boolean(resv.Item));
    const live = await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `PROJECT#${pid}`, SK: "LIVE" } }));
    check("nothing left marked as running", !live.Item, live.Item);
    throw Object.assign(new Error("stop-mode done"), { done: true });
  }
  check("no error ended the task", !err, err);
  check("the first part ran out of time and handed off", dones[0]?.continues?.part === 2 && gens[0]?.stopped === "time", { continues: dones[0]?.continues, stopped: gens[0]?.stopped });
  check("the editor's socket was moved to each next part (resume)", resumes.length === dones.filter((d) => d.continues).length && resumes.every((r, i) => r.generationId === dones[i]?.continues?.generationId), resumes.map((r) => r.generationId));
  check("every part is recorded on one task, in order", gens.length >= 2 && gens.every((g, i) => (g.part ?? 1) === i + 1 && g.taskId === gens[0]!.generationId), gens.map((g) => [g.part, g.taskId === gens[0]!.generationId]));
  check("each part links to the next", gens.slice(0, -1).every((g, i) => g.continuedAs === gens[i + 1]!.generationId), gens.map((g) => g.continuedAs));
  const limit = Number(process.env.EXPECT_MAX_PARTS ?? 2);
  check(`stopped within the Console's part limit (${limit})`, gens.length <= limit, gens.length);
  const last = gens.at(-1)!;
  const failing = (last.checks?.verification?.failures ?? []) as string[];
  check("no success claim when the final checks failed", !failing.length || !/\b(all (checks|tests) pass(ed)?|everything works|fully working)\b/i.test(String(last.message ?? "")), { failing: failing.slice(0, 2), message: String(last.message ?? "").slice(0, 160) });
  check("nothing was deployed or published by the task", !msgs.some((m) => /deploy|publish/i.test(String(m.type))) && !gens.some((g) => g.deployed || g.published), null);
  check("the whole task's cost and time are on the last part", gens.length < 2 || (last.taskTotals?.parts === gens.length && Math.abs(last.taskTotals.chargedMicro - gens.reduce((s2, g) => s2 + Number(g.chargedMicro), 0)) <= gens.length), last.taskTotals);
  console.log(`  KIND=${process.env.LONG_KIND ?? "build"} parts=${gens.length} charged=$${(gens.reduce((s2, g) => s2 + Number(g.chargedMicro), 0) / 1e6).toFixed(2)} raw=$${(gens.reduce((s2, g) => s2 + Number(g.rawCostMicro ?? 0), 0) / 1e6).toFixed(2)} minutes=${minutes} final_checks=${failing.length ? "failing" : "ok"}`);
  check("later parts built on earlier work (files from part 1 still there)", (gens[0]?.files ?? []).filter((f: string) => !(f in files)).length === 0, (gens[0]?.files ?? []).filter((f: string) => !(f in files)));
  check("every later part changed files (no part spent its time only re-reading)", gens.slice(1).every((g) => (g.files ?? []).length > 0), gens.map((g) => (g.files ?? []).length));
  check("no bare 'Done.' when time ran out", !dones.some((d) => /^Done\.?$/.test(String(d.message ?? "").trim().split("\n")[0]!) && (d.continues || gens.at(-1)?.stopped === "time")), dones.map((d) => String(d.message).slice(0, 60)));
  if (!SEED) check("the app was built", Object.keys(files).filter((f) => /\.(jsx|tsx)$/.test(f)).length >= 5, Object.keys(files).length);
  check("each part was charged its own usage", gens.every((g) => Number(g.chargedMicro) > 0), gens.map((g) => g.chargedMicro));
  const resv = await Promise.all(gens.map((g) => ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: `RESV#${g.generationId}` } }))));
  check("every part's reservation was settled", resv.every((r) => !r.Item), resv.map((r) => Boolean(r.Item)));
  check("the user is told it carried on", dones.filter((d) => d.continues).every((d) => /carrying on with part \d/.test(String(d.message))), dones.map((d) => String(d.message).slice(0, 80)));
  const live = await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `PROJECT#${pid}`, SK: "LIVE" } }));
  check("nothing left marked as running on the project", !live.Item, live.Item);
} catch (e) {
  if (!(e as { done?: boolean }).done) throw e;
} finally {
  await h.teardown();
}
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
