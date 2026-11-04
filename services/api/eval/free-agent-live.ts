/**
 * Live check: a Free account can have the agent build an app (GPT-OSS 120B, never Claude; smaller budget).
 *   STACK=CodaqDev npx tsx eval/free-agent-live.ts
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
await h.setup(5_000_000);
try {
  // Back to a real Free account with the normal $5 sign-up credit.
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": "FREE" } }));
  const me = (await h.api("GET", "/me")).body;
  check("the account is on Free with the agent included", me.plan === "FREE" && me.limits?.agent === true, { plan: me.plan, agent: me.limits?.agent });
  const pid = await h.createProject("Free build");
  const r = await h.generate(pid, "Build a website for Crumb & Co, a neighbourhood bakery in Lagos: a hero, today's bakes with prices, opening hours and a contact form.", { timeoutMs: 600_000 });
  const { files } = await h.project(pid);
  const gens = await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :g)", ExpressionAttributeValues: { ":p": `PROJECT#${pid}`, ":g": "GEN#" } }));
  const g = (gens.Items ?? []).sort((a, b) => String(b.SK).localeCompare(String(a.SK)))[0] ?? {};
  check("a Free account's build request is built by the agent", Boolean(r.done) && !r.error, r.error);
  check("the agent wrote the app's files", Object.keys(files).length >= 2 && Object.values(files).join("").toLowerCase().includes("crumb"), Object.keys(files));
  check("Free builds never use Claude (GPT-OSS 120B)", (g.model ?? r.model) === "gpt-oss-120b" && !String(g.model ?? r.model).startsWith("claude"), g.model ?? r.model);
  const after = (await h.api("GET", "/me")).body;
  console.log(`cost: charged $${(Number(g.chargedMicro ?? 0) / 1e6).toFixed(2)} (AI cost $${(Number(g.rawCostMicro ?? 0) / 1e6).toFixed(2)}), ${Math.round(r.latencyMs / 1000)}s, credit left $${(after.balanceMicro / 1e6).toFixed(2)}, model calls ${g.modelCalls}`);
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
