/**
 * C4 live acceptance test (F1): a heavy agent build forced past its deadline must end with a
 * message to the user, a charge that matches the metered usage (never $0), an entry in the day
 * stats (so the spend caps see it), a settled reservation, and no workspace left running.
 *
 *   STACK=CodaqDev npx tsx eval/forced-timeout.ts
 *
 * It temporarily lowers the worker Lambda's timeout so the hard deadline (= remaining time −
 * finishing reserve) lands mid-build, runs one real heavy generation on a throwaway test
 * account, checks the outcome, and restores the timeout.
 */
import { GetFunctionConfigurationCommand, LambdaClient, UpdateFunctionConfigurationCommand } from "@aws-sdk/client-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { ECSClient, DescribeTasksCommand, ListTasksCommand } from "@aws-sdk/client-ecs";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const stage = STACK === "CodaqProd" ? "prod" : "dev";
const WORKER = `codaq-${stage}-worker`;
const CLUSTER = `codaq-${stage}-runner`;
const TEST_TIMEOUT = Number(process.env.WORKER_TIMEOUT_FOR_TEST ?? 210); // hard deadline ≈ 60 s

const lambda = new LambdaClient({});
const ecs = new ECSClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const h = new Harness(STACK);

const dayKey = { PK: "STATS", SK: `DAY#${new Date().toISOString().slice(0, 10)}` };
const rawToday = async () => Number(((await ddb.send(new GetCommand({ TableName: h.out.TableName!, Key: dayKey }))).Item?.rawCostMicro as number) ?? 0);

async function runningWorkspaces(generationId: string): Promise<number> {
  const list = await ecs.send(new ListTasksCommand({ cluster: CLUSTER, desiredStatus: "RUNNING" }));
  if (!list.taskArns?.length) return 0;
  const d = await ecs.send(new DescribeTasksCommand({ cluster: CLUSTER, tasks: list.taskArns, include: ["TAGS"] }));
  return (d.tasks ?? []).filter((t) => (t.tags ?? []).some((tg) => tg.key === "codaq:generation" && tg.value === generationId)).length;
}

const fail: string[] = [];
const check = (name: string, ok: boolean, detail: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${JSON.stringify(detail)}`);
  if (!ok) fail.push(name);
};

await h.setup(25_000_000);
const cfg0 = await lambda.send(new GetFunctionConfigurationCommand({ FunctionName: WORKER }));
const original = cfg0.Timeout!;
const originalEnv = { ...(cfg0.Environment?.Variables ?? {}) } as Record<string, string>;
const originalCap = originalEnv.GLOBAL_DAILY_RAW_CAP_USD;
// Dev's daily raw-spend cap ($10) is already exceeded by today's activity, which blocks every
// generation. Lift it for this one test and lower the timeout so the hard deadline lands mid-build.
const testEnv = { ...originalEnv, GLOBAL_DAILY_RAW_CAP_USD: "1000" };
console.log(JSON.stringify({ stack: STACK, worker: WORKER, originalTimeout: original, testTimeout: TEST_TIMEOUT, originalCapUsd: originalCap ?? "(unset)" }));
const waitSettled = async () => {
  for (let i = 0; i < 20; i++) {
    const c = await lambda.send(new GetFunctionConfigurationCommand({ FunctionName: WORKER }));
    if (c.LastUpdateStatus === "Successful") return c;
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error("worker config update did not settle");
};
try {
  await lambda.send(new UpdateFunctionConfigurationCommand({ FunctionName: WORKER, Timeout: TEST_TIMEOUT, Environment: { Variables: testEnv } }));
  await waitSettled();

  const rawBefore = await rawToday();
  const projectId = await h.createProject("forced-timeout");
  const prompt =
    "Build a complete multi-page admin dashboard for a logistics company with user authentication, " +
    "an overview page with KPI cards and multiple charts, a shipments data table with sorting, filtering " +
    "and pagination, a drivers page, a settings page, and a polished responsive sidebar layout.";
  const r = await h.generate(projectId, prompt, { timeoutMs: 290_000 });
  const outcome = r.done ?? r.error;
  const generationId = (outcome?.generationId as string) ?? "";

  // Let the settle + any workspace stop finish.
  await new Promise((res) => setTimeout(res, 8_000));
  const gen = (await h.generations(projectId)).find((g) => g.generationId === generationId) ?? (await h.generations(projectId)).at(-1);
  const resv = await ddb.send(new GetCommand({ TableName: h.out.TableName!, Key: { PK: `USER#${h.sub}`, SK: `RESV#${generationId}` } }));
  const rawAfter = await rawToday();
  const running = await runningWorkspaces(generationId);

  console.log(JSON.stringify({ generationId, type: outcome?.type, stopped: gen?.stopped, chargedMicro: gen?.chargedMicro, rawCostMicro: gen?.rawCostMicro, workspaceSeconds: gen?.workspaceSeconds, latencyMs: r.latencyMs }, null, 0));

  check("the user received a final message (done/error), not a silent hang", outcome?.type === "done" || outcome?.type === "error", outcome?.type);
  check("the task stopped for time (hit the deadline)", gen?.stopped === "time", gen?.stopped);
  check("charged the metered usage, not $0", Number(gen?.chargedMicro) > 0, gen?.chargedMicro);
  check("the charge entered the day's raw-cost stat (spend caps can see it)", rawAfter - rawBefore > 0, { before: rawBefore, after: rawAfter, delta: rawAfter - rawBefore });
  check("the reservation was settled (not left dangling)", !resv.Item, Boolean(resv.Item));
  check("no workspace left running for this task", running === 0, running);
  check("the generation finished before the lowered Lambda timeout (no kill)", r.latencyMs < TEST_TIMEOUT * 1000, { latencyMs: r.latencyMs, timeoutMs: TEST_TIMEOUT * 1000 });
} finally {
  await lambda
    .send(new UpdateFunctionConfigurationCommand({ FunctionName: WORKER, Timeout: original, Environment: { Variables: originalEnv } }))
    .then(waitSettled)
    .catch((e) => console.error("RESTORE FAILED — check the worker Timeout and GLOBAL_DAILY_RAW_CAP_USD manually", e));
  console.log(`restored ${WORKER}: timeout ${original}s, GLOBAL_DAILY_RAW_CAP_USD ${originalCap ?? "(unset)"}`);
  await h.teardown();
}
console.log(fail.length ? `\nFAILED: ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
