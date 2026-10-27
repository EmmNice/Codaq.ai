/**
 * Live check of long tasks (capability "longTasks"): a build that runs out of time carries on in a
 * fresh worker from a hand-off, and the editor's own socket follows it without doing anything.
 *
 *   STACK=CodaqLab npx tsx eval/long-task-live.ts
 *
 * Like eval/forced-timeout.ts it temporarily lowers the worker's timeout (WORKER_TIMEOUT_FOR_TEST,
 * default 330 s, so each part has about 3 minutes), runs one heavy build on a throwaway account,
 * checks every part, and restores the timeout.
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { GetFunctionConfigurationCommand, LambdaClient, UpdateFunctionConfigurationCommand } from "@aws-sdk/client-lambda";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqLab";
const stage = STACK.replace(/^Codaq/, "").toLowerCase();
const WORKER = `codaq-${stage}-worker`;
const TEST_TIMEOUT = Number(process.env.WORKER_TIMEOUT_FOR_TEST ?? 330);
const lambda = new LambdaClient({});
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
const cfg0 = await lambda.send(new GetFunctionConfigurationCommand({ FunctionName: WORKER }));
const original = cfg0.Timeout!;
const settle = async () => {
  for (let i = 0; i < 30; i++) {
    if ((await lambda.send(new GetFunctionConfigurationCommand({ FunctionName: WORKER }))).LastUpdateStatus === "Successful") return;
    await new Promise((r) => setTimeout(r, 2_000));
  }
};
const started = Date.now();
try {
  await lambda.send(new UpdateFunctionConfigurationCommand({ FunctionName: WORKER, Timeout: TEST_TIMEOUT }));
  await settle();
  const pid = await h.createProject("long task");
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

  check("no error ended the task", !err, err);
  check("the first part ran out of time and handed off", dones[0]?.continues?.part === 2 && gens[0]?.stopped === "time", { continues: dones[0]?.continues, stopped: gens[0]?.stopped });
  check("the editor's socket was moved to each next part (resume)", resumes.length === dones.filter((d) => d.continues).length && resumes.every((r, i) => r.generationId === dones[i]?.continues?.generationId), resumes.map((r) => r.generationId));
  check("every part is recorded on one task, in order", gens.length >= 2 && gens.every((g, i) => (g.part ?? 1) === i + 1 && g.taskId === gens[0]!.generationId), gens.map((g) => [g.part, g.taskId === gens[0]!.generationId]));
  check("each part links to the next", gens.slice(0, -1).every((g, i) => g.continuedAs === gens[i + 1]!.generationId), gens.map((g) => g.continuedAs));
  check("stopped within the Console's part limit (3)", gens.length <= 3, gens.length);
  check("later parts built on earlier work (files from part 1 still there)", (gens[0]?.files ?? []).filter((f: string) => !(f in files)).length === 0, (gens[0]?.files ?? []).filter((f: string) => !(f in files)));
  check("every later part changed files (no part spent its time only re-reading)", gens.slice(1).every((g) => (g.files ?? []).length > 0), gens.map((g) => (g.files ?? []).length));
  check("no bare 'Done.' when time ran out", !dones.some((d) => /^Done\.?$/.test(String(d.message ?? "").trim().split("\n")[0]!) && (d.continues || gens.at(-1)?.stopped === "time")), dones.map((d) => String(d.message).slice(0, 60)));
  check("the app was built", Object.keys(files).filter((f) => /\.(jsx|tsx)$/.test(f)).length >= 5, Object.keys(files).length);
  check("each part was charged its own usage", gens.every((g) => Number(g.chargedMicro) > 0), gens.map((g) => g.chargedMicro));
  const resv = await Promise.all(gens.map((g) => ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: `RESV#${g.generationId}` } }))));
  check("every part's reservation was settled", resv.every((r) => !r.Item), resv.map((r) => Boolean(r.Item)));
  check("the user is told it carried on", dones.filter((d) => d.continues).every((d) => /carrying on with part \d/.test(String(d.message))), dones.map((d) => String(d.message).slice(0, 80)));
  const live = await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `PROJECT#${pid}`, SK: "LIVE" } }));
  check("nothing left marked as running on the project", !live.Item, live.Item);
} finally {
  await lambda.send(new UpdateFunctionConfigurationCommand({ FunctionName: WORKER, Timeout: original })).then(settle).catch((e) => console.error("RESTORE FAILED: set the worker timeout back by hand", e));
  console.log(`restored ${WORKER} timeout to ${original}s`);
  await h.teardown();
}
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
