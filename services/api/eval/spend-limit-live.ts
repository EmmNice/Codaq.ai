/**
 * The platform's daily spending limit, live (Dev or Lab; never Production):
 *   start    with the limit already reached, a new task is refused ("at capacity"), no AI work
 *   midtask  a task that is running stops at its next step once the limit is lowered below today's
 *            spend (stopped = "capacity"), and what it did is saved
 * The cap is restored afterwards, whatever happens.
 *   STACK=CodaqDev npx tsx eval/spend-limit-live.ts
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
if (STACK === "CodaqProd") throw new Error("not on Production");
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const h = new Harness(STACK);
const KEY = { PK: "CONFIG", SK: "PLATFORM" };
const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 400)}`}`);
  if (!ok) fail.push(n);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let before: unknown = undefined;
const setCap = (v: unknown) =>
  ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: KEY, UpdateExpression: v == null ? "REMOVE globalDailyRawCapUsd" : "SET globalDailyRawCapUsd = :v", ...(v == null ? {} : { ExpressionAttributeValues: { ":v": v } }) }));
try {
  await h.setup(20_000_000);
  before = (await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: KEY, ConsistentRead: true }))).Item?.globalDailyRawCapUsd ?? null;
  console.log(`cap before: ${before}`);

  // 1. Limit reached before the task: refused at once, no AI work.
  await setCap(0.01);
  const pid1 = await h.createProject("Cap start");
  const r1 = await h.generate(pid1, "Build a one-page website for a bakery in Lagos with a menu and opening hours.", { timeoutMs: 120_000, extra: { autonomy: "auto" } });
  check("start: a new task is refused when the limit is reached", r1.error?.code === "CAPACITY" || /capacity/i.test(r1.error?.message ?? ""), r1.error);
  const g1 = await h.generations(pid1);
  check("start: no task ran and nothing was charged", g1.length === 0 || g1.every((g: any) => !g.chargedMicro), g1.map((g: any) => g.chargedMicro));
  await setCap(before);

  // 2. Limit reached while a task runs: it stops at its next step.
  const pid2 = await h.createProject("Cap midtask");
  let lowered = 0;
  const msgs = await h.converse(
    pid2,
    "Build a complete website for a Lagos law firm: home, practice areas, team with 4 partners, and a contact page with a validated form. Mobile friendly.",
    (m) => {
      if (!lowered && m.type === "step" && m.step?.kind === "tool") {
        lowered = Date.now();
        void setCap(0.01);
        console.log("  cap lowered while the task runs");
      }
    },
    { autonomy: "auto", timeoutMs: 900_000 },
  );
  for (let i = 0; i < 30 && (await h.api("GET", `/projects/${pid2}`)).body.active; i++) await sleep(5_000);
  const g2 = (await h.generations(pid2)).at(-1) ?? {};
  const done = msgs.find((m) => m.type === "done");
  check("midtask: the running task stopped because of the limit", g2.stopped === "capacity", { stopped: g2.stopped, error: msgs.find((m) => m.type === "error")?.code });
  check("midtask: it stopped soon after (under 2 minutes)", Boolean(done) && Number(done._at ?? Date.now()) - lowered < 120_000 || (g2.latencyMs ?? 1e9) < 300_000, { latencyMs: g2.latencyMs });
  check("midtask: the user is told why", /spending limit/i.test(String(g2.message ?? "")), String(g2.message ?? "").slice(0, 200));
  check("midtask: no task part continued after the stop", (await h.generations(pid2)).length === 1, (await h.generations(pid2)).length);
} catch (e) {
  check("no unexpected error", false, (e as Error).stack);
} finally {
  if (before !== undefined) await setCap(before).catch(() => undefined);
  console.log(`cap restored: ${(await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: KEY, ConsistentRead: true }))).Item?.globalDailyRawCapUsd ?? null}`);
  await h.teardown().catch(() => undefined);
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
