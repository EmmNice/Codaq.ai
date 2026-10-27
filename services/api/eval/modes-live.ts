/**
 * Live check of the Codaq AI modes on a deployed stage. The rules are enforced by the server, so
 * this sends the requests a modified app could send and checks what the server actually does.
 *   STACK=CodaqDev npx tsx eval/modes-live.ts            all parts
 *   STACK=CodaqDev PART=free|pro|scale npx tsx eval/modes-live.ts   one part (each under ~15 min)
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
/** What the task was priced at: the recorded markup and charged ÷ AI cost (ledger check). */
const price = (g: Record<string, unknown>) => ({ markupX: Number(g.markupX), effective: Number(g.rawCostMicro) ? Math.round((Number(g.chargedMicro) / Number(g.rawCostMicro)) * 100) / 100 : null, mode: g.codaqMode ?? null });
const PART = process.env.PART;
const run = (p: string) => !PART || PART === p;
const balance = async () => Number((await h.api("GET", "/me")).body.balanceMicro);
/**
 * Credit tracked per build: once nothing is running (a long build may continue in another part),
 * the balance drop equals the sum of the charges recorded on the project's generations.
 */
const charged = async (name: string, before: number, pid: string) => {
  for (let i = 0; i < 90; i++) {
    const me = (await h.api("GET", "/me")).body;
    if (!Number(me.activeGenerations ?? 0)) break;
    await new Promise((r) => setTimeout(r, 10_000));
  }
  const r = await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :g)", ExpressionAttributeValues: { ":p": `PROJECT#${pid}`, ":g": "GEN#" } }));
  const gens = (r.Items ?? []).map((g) => ({ sk: g.SK, status: g.status, charged: Number(g.chargedMicro ?? 0), part: g.part }));
  const sum = gens.reduce((a, g) => a + g.charged, 0);
  const after = await balance();
  check(`${name}: the balance went down by exactly what its build parts were charged`, sum > 0 && before - after === sum, { before, after, drop: before - after, sum, gens });
};
const empty: Record<string, unknown> = {};
const SMALL = "Build a one-page site for Bloom, a florist: a hero and a contact form.";
const BIG = "Build a CRM dashboard for Ledgerline with sign-in, a contacts table with search, and a deals pipeline.";

await h.setup(20_000_000);
try {
  let gFree = empty, gFast = empty, gPro = empty, gAuto = empty, gMax = empty;
  if (run("free")) {
  await setPlan("FREE");
  check("Free: /me shows the 3 modes, all locked", JSON.stringify(await usable()) === "[]" && (await modes()).length === 3, await modes());
  const pid = await h.createProject("modes free");
  for (const m of ["codaq-fast", "codaq-pro", "codaq-max"]) {
    const r = await h.generate(pid, SMALL, { model: m, timeoutMs: 60_000 });
    check(`Free: the server refuses ${m}`, r.error?.code === "MODE_NOT_IN_PLAN" && !r.done, r.error);
  }
  const b0 = await balance();
  const freeAuto = await h.generate(pid, SMALL, { model: "auto", timeoutMs: 600_000 });
  gFree = await lastGen(pid);
  check("Free: Auto builds on GPT-OSS 120B (no Claude on Free)", Boolean(freeAuto.done) && gFree.model === "gpt-oss-120b", { model: gFree.model, ...price(gFree), error: freeAuto.error });
  await charged("Free build", b0, pid);

  }
  if (run("pro")) {
  await setPlan("PRO");
  check("Plus: only Fast is usable, Pro and Max locked", JSON.stringify(await usable()) === JSON.stringify(["codaq-fast"]), await usable());
  const pid = await h.createProject("modes plus");
  const proMax = await h.generate(pid, BIG, { model: "codaq-max", timeoutMs: 60_000 });
  check("Plus: the server refuses Codaq Max and names Team", proMax.error?.code === "MODE_NOT_IN_PLAN" && /Team/.test(proMax.error?.message ?? "") && !proMax.done, proMax.error);
  for (const opus of ["claude-opus-4-6", "claude-opus-5-5"]) {
    const pin = await h.generate(pid, BIG, { model: opus, timeoutMs: 60_000 });
    check(`Plus: pinning ${opus} directly is refused too (no way around Max)`, ["MODEL_NOT_IN_PLAN", "INVALID_MODEL"].includes(pin.error?.code) && !pin.done, pin.error);
  }
  const b1 = await balance();
  const fast = await h.generate(pid, SMALL, { model: "codaq-fast", timeoutMs: 600_000 });
  gFast = await lastGen(pid);
  check("Plus: Codaq Fast builds on Haiku at 2×", Boolean(fast.done) && gFast.model === "claude-haiku-4-5" && price(gFast).markupX === 2, { model: gFast.model, ...price(gFast), error: fast.error });
  await charged("Plus Fast build", b1, pid);
  const pidAuto = await h.createProject("modes plus auto");
  const b2 = await balance();
  const auto = await h.generate(pidAuto, BIG, { model: "auto", timeoutMs: 900_000 });
  gAuto = await lastGen(pidAuto);
  check("Plus: Auto never uses Opus", Boolean(auto.done) && !String(gAuto.model).includes("opus") && gAuto.codaqMode == null, { model: gAuto.model, complexity: gAuto.complexity, error: auto.error });
  await charged("Plus Auto build", b2, pidAuto);
  }
  if (run("scale")) {
  await setPlan("SCALE");
  check("Scale: Fast and Pro usable, Max still locked", JSON.stringify(await usable()) === JSON.stringify(["codaq-fast", "codaq-pro"]), await usable());
  const pid = await h.createProject("modes scale");
  const scaleMax = await h.generate(pid, BIG, { model: "codaq-max", timeoutMs: 60_000 });
  check("Scale: Codaq Max is refused (Team only)", scaleMax.error?.code === "MODE_NOT_IN_PLAN" && /Team/.test(scaleMax.error?.message ?? ""), scaleMax.error);
  }
  if (run("team")) {
  await setPlan("TEAM");
  check("Team: all 3 modes usable", (await usable()).length === 3, await usable());
  const pidMax = await h.createProject("modes team max");
  const b3 = await balance();
  const max = await h.generate(pidMax, SMALL, { model: "codaq-max", timeoutMs: 900_000 });
  gMax = await lastGen(pidMax);
  check("Team: Codaq Max builds on Opus at 5×", Boolean(max.done) && String(gMax.model).startsWith("claude-opus") && price(gMax).markupX === 5, { model: gMax.model, ...price(gMax), error: max.error });
  await charged("Team Max build", b3, pidMax);
  }
  for (const [name, g] of [["Free Auto", gFree], ["Fast", gFast], ["Pro", gPro], ["Auto", gAuto], ["Max", gMax]] as const) {
    if (g === empty) continue;
    const p = price(g);
    // The ledger agrees with the recorded rate (allowing for rounding of tiny amounts).
    check(`${name}: charged ÷ AI cost matches its markup`, p.effective != null && Math.abs(p.effective - p.markupX) <= 0.05, p);
  }
  console.log(
    `costs: Free $${(Number(gFree.chargedMicro ?? 0) / 1e6).toFixed(2)}, Pro mode $${(Number(gPro.chargedMicro ?? 0) / 1e6).toFixed(2)}, Fast $${(Number(gFast.chargedMicro ?? 0) / 1e6).toFixed(2)} (${gFast.modelCalls} calls), Pro/Auto $${(Number(gAuto.chargedMicro ?? 0) / 1e6).toFixed(2)} (${gAuto.modelCalls} calls), Max $${(Number(gMax.chargedMicro ?? 0) / 1e6).toFixed(2)} (${gMax.modelCalls} calls)`,
  );
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
