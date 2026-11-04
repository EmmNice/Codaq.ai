/**
 * Live checks for bring-your-own-key on a deployed stage.
 *   STACK=CodaqDev npx tsx eval/byok-live.ts
 *   BYOK_TEST_KEY=sk-… BYOK_TEST_PROVIDER=openai …   also runs a real build on a real key
 *
 * Without a real key it checks everything around it: plan gating, real provider rejections,
 * that nothing is stored for a rejected key, and that a BYOK request can't run on Free or without a key.
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { Harness } from "./harness.js";

const h = new Harness(process.env.STACK ?? "CodaqDev");
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 300)}`}`);
  if (!ok) fail.push(name);
};
const setPlan = (plan: string) =>
  ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": plan } }));
const balance = async () => Number((await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" } }))).Item?.balanceMicro);

await h.setup(5_000_000);
try {
  // ── Free: no access at all ──
  await setPlan("FREE");
  const freeList = await h.api("GET", "/byok");
  check("Free: the API integration endpoints are refused", freeList.status === 403 && freeList.body.error === "PLAN_REQUIRED", freeList.body);
  const freeSave = await h.api("PUT", "/byok/openai", { apiKey: "sk-proj-" + "a".repeat(40) });
  check("Free: saving a key is refused before the provider is even called", freeSave.status === 403, freeSave.status);
  const pidF = await h.createProject("byok free");
  const freeRun = await h.generate(pidF, "Build a one-page site for a bakery.", { model: "byok:openai", timeoutMs: 60_000 });
  check("Free: a request asking for a customer key is refused by the worker", freeRun.error?.code === "PLAN_REQUIRED" && !freeRun.done, freeRun.error);

  // ── Plus (internal id PRO): real provider checks with fake keys ──
  await setPlan("PRO");
  const list = await h.api("GET", "/byok");
  check("Plus: lists the four providers and no keys", list.status === 200 && list.body.providers?.length === 4 && list.body.keys?.length === 0, list.body.providers?.map((p: { id: string }) => p.id));
  const shape = await h.api("PUT", "/byok/anthropic", { apiKey: "this is not an api key at all" });
  check("text that can't be a key (spaces) is refused without calling the provider", shape.status === 400 && shape.body.error === "INVALID_KEY" && /no spaces/.test(shape.body.message), shape.body);
  const future = await h.api("PUT", "/byok/openai", { apiKey: "ok2.future-format_" + "z".repeat(40) });
  check("an unfamiliar key format is not refused by Codaq: the provider decides", future.status !== 200 && future.body.error !== undefined && !/no spaces/.test(future.body.message ?? ""), { status: future.status, error: future.body.error, message: future.body.message });
  const noModels = await h.api("GET", "/byok/openai/models");
  check("listing models without a saved key says so", noModels.status === 404 && noModels.body.error === "KEY_NOT_FOUND", noModels.body);
  for (const [provider, key] of [
    ["openai", "sk-proj-" + "x".repeat(48)],
    ["anthropic", "sk-ant-api03-" + "x".repeat(60)],
    ["openrouter", "sk-or-v1-" + "x".repeat(60)],
    ["gemini", "AIzaSy" + "x".repeat(33)],
  ] as const) {
    const r = await h.api("PUT", `/byok/${provider}`, { apiKey: key });
    check(`${provider}: the real provider rejects a fake key and Codaq says so (nothing saved)`, (r.status === 400 || r.status === 429) && ["INVALID_KEY", "PERMISSION_DENIED", "RATE_LIMITED"].includes(r.body.error) && !JSON.stringify(r.body).includes(key), { status: r.status, error: r.body.error, message: r.body.message });
  }
  const stored = await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :b)", ExpressionAttributeValues: { ":p": `USER#${h.sub}`, ":b": "BYOK#" } }));
  check("nothing is stored for rejected keys", (stored.Items ?? []).length === 0, (stored.Items ?? []).length);
  const pid = await h.createProject("byok plus");
  const noKey = await h.generate(pid, "Build a one-page site for a bakery.", { model: "byok:anthropic", timeoutMs: 60_000 });
  check("choosing a key that isn't saved is refused with a clear message", noKey.error?.code === "BYOK_NOT_SET", noKey.error);
  const bad = await h.api("PUT", "/byok/evilcorp", { apiKey: "sk-" + "a".repeat(40) });
  check("unknown providers are refused", bad.status === 404, bad.status);

  // ── Optional: a real key, end to end ──
  const realKey = process.env.BYOK_TEST_KEY;
  const realProvider = process.env.BYOK_TEST_PROVIDER as "openai" | "anthropic" | "gemini" | "openrouter" | undefined;
  if (realKey && realProvider) {
    const saved = await h.api("PUT", `/byok/${realProvider}`, { apiKey: realKey, ...(process.env.BYOK_TEST_MODEL ? { model: process.env.BYOK_TEST_MODEL } : {}) });
    check("a real key is checked with the provider and saved", saved.status === 200 && saved.body.enabled === true && !JSON.stringify(saved.body).includes(realKey.slice(8, 20)), { status: saved.status, hint: saved.body.hint, model: saved.body.model, error: saved.body.message });
    const models = (saved.body.models ?? []) as { id: string; name: string; context?: number }[];
    check("saving lists the key's models with names", models.length > 0 && models.every((m) => typeof m.id === "string" && typeof m.name === "string") && models.some((m) => m.id === saved.body.model), { count: models.length, first: models.slice(0, 3) });
    const refreshed = await h.api("GET", `/byok/${realProvider}/models`);
    check("Refresh models fetches the list again from the provider", refreshed.status === 200 && refreshed.body.models?.length > 0, { status: refreshed.status, count: refreshed.body.models?.length, error: refreshed.body.message });
    const other = models.find((m) => m.id !== saved.body.model && /flash|mini|haiku/i.test(m.id) && !/image|tts|audio|live|robotics|computer/i.test(m.id))?.id;
    if (other) {
      const sw = await h.api("PATCH", `/byok/${realProvider}`, { model: other });
      check("choosing another model tests it, then switches", (sw.status === 200 && sw.body.model === other) || (sw.status === 400 && sw.body.error === "MODEL_NOT_ALLOWED"), { status: sw.status, model: sw.body.model, error: sw.body.error, message: sw.body.message });
      await h.api("PATCH", `/byok/${realProvider}`, { model: saved.body.model });
    }
    const bogus = await h.api("PATCH", `/byok/${realProvider}`, { model: "no-such-model-xyz" });
    check("a model the key can't use is refused and the old one is kept", bogus.status >= 400 && (await h.api("GET", "/byok")).body.keys?.[0]?.model === saved.body.model, { status: bogus.status, error: bogus.body.error, message: bogus.body.message });
    const item = (await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: `BYOK#${realProvider}` } }))).Item;
    check("the database holds only the sealed key (AES-256-GCM), never the plaintext", item?.sealed?.alg === "AES-256-GCM" && !JSON.stringify(item).includes(realKey.slice(8, 20)));
    const before = await balance();
    const run = await h.generate(pid, "Build a one-page site for Crumb, a bakery: a heading, three bakes with prices and a contact line.", { model: `byok:${realProvider}`, timeoutMs: 600_000 });
    const after = await balance();
    const gens = await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :g)", ExpressionAttributeValues: { ":p": `PROJECT#${pid}`, ":g": "GEN#" } }));
    const g = (gens.Items ?? []).sort((a, b) => String(b.SK).localeCompare(String(a.SK)))[0] ?? {};
    const ai = Object.entries((g.costBreakdown ?? {}) as Record<string, { chargeMicro: number }>).filter(([k]) => !k.startsWith("workspace:")).reduce((s, [, v]) => s + v.chargeMicro, 0);
    check("the agent builds on the customer's key", Boolean(run.done) && String(g.model).startsWith("byok:"), { model: g.model, error: run.error });
    check("zero Codaq AI credit for the request (only workspace time, if any)", ai === 0 && before - after === Number(g.chargedMicro ?? 0), { aiChargeMicro: ai, totalChargedMicro: g.chargedMicro, balanceDrop: before - after });
    const off = await h.api("PATCH", `/byok/${realProvider}`, { enabled: false });
    const offRun = await h.generate(pid, "Add a footer.", { model: `byok:${realProvider}`, timeoutMs: 60_000 });
    check("a key turned off is not used", off.status === 200 && offRun.error?.code === "BYOK_DISABLED", offRun.error);
    await h.api("DELETE", `/byok/${realProvider}`);
  } else {
    console.log("(no BYOK_TEST_KEY: skipped the real-key build)");
  }
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
