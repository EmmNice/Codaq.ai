/**
 * One-off: adds the GSI2 listing keys introduced with the expanded staff console to items
 * created before it (projects, runs, generations) and the PUBLISHED pointers. Idempotent.
 *
 *   TABLE=codaq-dev-main npx tsx scripts/backfill-admin-indexes.ts
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";

const TABLE = process.env.TABLE;
if (!TABLE) throw new Error("Set TABLE, e.g. TABLE=codaq-dev-main");
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const counts = { projects: 0, runs: 0, generations: 0, published: 0 };
let start: Record<string, unknown> | undefined;
do {
  const res = await ddb.send(
    new ScanCommand({
      TableName: TABLE,
      FilterExpression: "#t IN (:p, :r, :g) AND attribute_not_exists(GSI2PK)",
      ExpressionAttributeNames: { "#t": "type" },
      ExpressionAttributeValues: { ":p": "PROJECT", ":r": "RUN", ":g": "GENERATION" },
      ExclusiveStartKey: start,
    }),
  );
  for (const i of res.Items ?? []) {
    const iso = String(i.createdAt ?? i.startedAt ?? new Date().toISOString());
    const [pk, sk] =
      i.type === "PROJECT" ? ["PROJECTS", `${iso}#${i.projectId}`] : i.type === "RUN" ? ["RUNS", `${iso}#${i.runId}`] : [`GEN#${iso.slice(0, 10)}`, `${iso}#${i.generationId}`];
    await ddb.send(
      new UpdateCommand({ TableName: TABLE, Key: { PK: i.PK, SK: i.SK }, UpdateExpression: "SET GSI2PK = :pk, GSI2SK = :sk", ExpressionAttributeValues: { ":pk": pk, ":sk": sk } }),
    );
    if (i.type === "PROJECT") {
      counts.projects++;
      if (i.publishedUrl) {
        await ddb.send(
          new PutCommand({
            TableName: TABLE,
            Item: { PK: "PUBLISHED", SK: i.projectId, type: "PUBLISHED", sub: i.sub, projectId: i.projectId, projectName: i.name, slug: i.publishedSlug, url: i.publishedUrl, publishedAt: i.publishedAt },
          }),
        );
        counts.published++;
      }
    } else if (i.type === "RUN") counts.runs++;
    else counts.generations++;
  }
  start = res.LastEvaluatedKey;
} while (start);
console.log("backfilled", counts);
