/**
 * Live check of the Codaq AI modes on a deployed stage. The rules are enforced by the server, so
 * this sends the requests a modified app could send and checks what the server actually does.
 *   STACK=CodaqDev npx tsx eval/modes-live.ts
 *
 *  - Free: Auto only; Fast/Pro/Max requests are refused
 *  - Pro: Auto, Fast and Pro work, Max is refused; Auto picks per task and never uses Opus
 *  - Scale: Max builds on Opus with deeper reasoning
 *  - /me lists the modes with the right locks
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { Harness } from "./harness.js";

const h = new Harness(process.env.STACK ?? "CodaqDev");
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 300)}`}`);
  if (!ok) fail.push(name);
};
const setPlan = (plan: string) =>
  ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p, balanceMicro = :b", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": plan, ":b": 20_000_000 } }));
const lastGen = async (pid: string) => {
  const r = await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :g)", ExpressionAttributeValues: { ":p": `PROJECT#${pid}`, ":g": "GEN#" } }));
  return (r.Items ?? []).sort((a, b) => String(b.SK).localeCompare(String(a.SK)))[0] ?? {};
};
const modes = async () => (await h.api("GET", "/me")).body.modes as { id: string; available: boolean }[];
const usable = async () => (await modes()).filter((m) => m.available).map((m) => m.id);
const SMALL = "Build a one-page site for Bloom, a florist: a hero and a contact form.";
const BIG = "Build a CRM dashboard for Ledgerline with sign-in, a contacts table with search, and a deals pipeline.";

await h.setup(20_000_000);
try {
  // ── Free ──
  await setPlan("FREE");
  check("Free: /me shows the 3 modes, all locked", JSON.stringify(await usable()) === "[]" && (await modes()).length === 3, await modes());
  let pid = await h.createProject("modes free");
  for (const m of ["codaq-fast", "codaq-pro", "codaq-max"]) {
    const r = await h.generate(pid, SMALL, { model: m, timeoutMs: 60_000 });
    check(`Free: the server refuses ${m}`, r.error?.code === "MODE_NOT_IN_PLAN" && !r.done, r.error);
  }

  // ── Pro ──
  await setPlan("PRO");
  check("Pro: Fast and Pro usable, Max locked", JSON.stringify(await usable()) === JSON.stringify(["codaq-fast", "codaq-pro"]), await usable());
  pid = await h.createProject("modes pro");
  const proMax = await h.generate(pid, BIG, { model: "codaq-max", timeoutMs: 60_000 });
  check("Pro: the server refuses Codaq Max", proMax.error?.code === "MODE_NOT_IN_PLAN" && /Scale/.test(proMax.error?.message ?? ""), proMax.error);
  const proPinOpus = await h.generate(pid, BIG, { model: "claude-opus-4-6", timeoutMs: 60_000 });
  check("Pro: pinning Opus directly is refused too (no way around Max)", proPinOpus.error?.code === "MODEL_NOT_IN_PLAN", proPinOpus.error);
  const fast = await h.generate(pid, SMALL, { model: "codaq-fast", timeoutMs: 600_000 });
  const gFast = await lastGen(pid);
  check("Pro: Codaq Fast builds on Haiku", Boolean(fast.done) && gFast.model === "claude-haiku-4-5", { model: gFast.model, error: fast.error });
  const pidAuto = await h.createProject("modes pro auto");
  const auto = await h.generate(pidAuto, BIG, { model: "auto", timeoutMs: 900_000 });
  const gAuto = await lastGen(pidAuto);
  check("Pro: Auto picks Sonnet for a big build, never Opus", Boolean(auto.done) && gAuto.model === "claude-sonnet-4-6", { model: gAuto.model, complexity: gAuto.complexity, error: auto.error });

  // ── Scale ──
  await setPlan("SCALE");
  check("Scale: all 3 modes usable", (await usable()).length === 3, await usable());
  const pidMax = await h.createProject("modes scale max");
  const max = await h.generate(pidMax, BIG, { model: "codaq-max", timeoutMs: 900_000 });
  const gMax = await lastGen(pidMax);
  check("Scale: Codaq Max builds on Opus", Boolean(max.done) && String(gMax.model).startsWith("claude-opus"), { model: gMax.model, error: max.error });
  console.log(
    `costs: Fast $${(Number(gFast.chargedMicro ?? 0) / 1e6).toFixed(2)} (${gFast.modelCalls} calls), Pro/Auto $${(Number(gAuto.chargedMicro ?? 0) / 1e6).toFixed(2)} (${gAuto.modelCalls} calls), Max $${(Number(gMax.chargedMicro ?? 0) / 1e6).toFixed(2)} (${gMax.modelCalls} calls)`,
  );
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
