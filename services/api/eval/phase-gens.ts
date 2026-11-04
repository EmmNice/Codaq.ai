/**
 * Read-only: prints every phase run of a Lab project with its test lines and visitor-test results.
 * Usage: P=<projectId> npx tsx eval/phase-gens.ts
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "us-east-1" }));
const TABLE = process.env.TABLE ?? "codaq-lab-main";
const r = await ddb.send(new QueryCommand({ TableName: TABLE, KeyConditionExpression: "PK = :p AND begins_with(SK, :s)", ExpressionAttributeValues: { ":p": `PROJECT#${process.env.P}`, ":s": "GEN#" } }));
for (const g of r.Items ?? []) {
  const ph = g.phase ?? {};
  console.log(`${String(g.SK).slice(4, 28)} ${g.intent} stopped=${g.stopped ?? "-"} passed=${ph.passed} n=${ph.n ?? "-"} $${((g.chargedMicro ?? 0) / 1e6).toFixed(2)}`);
  for (const t of ph.tests ?? []) console.log(`    ${String(t).slice(0, Number(process.env.W ?? 700))}`);
  for (const x of g.checks?.featureTest?.results ?? []) console.log(`     FT ${x.works ? "ok " : "BAD"} ${x.feature} | ${String(x.problem ?? x.evidence ?? "").slice(0, 260)}`);
}
