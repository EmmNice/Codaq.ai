/**
 * Deleting projects and accounts, including everything that keeps costing money or holds user
 * data: the project's managed database (Aurora DSQL cluster), its published app, its files and
 * stored tokens. Used by the customer API (delete a project, delete my account) and by staff
 * (delete an account on request).
 *
 * Ledger entries are kept: they are financial records. Everything else under the account goes.
 */
import { AdminDeleteUserCommand, CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import { CloudFrontClient, CreateInvalidationCommand } from "@aws-sdk/client-cloudfront";
import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { DeleteCommand, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { canonicalEmail, keys } from "@codaq/core";
import { deleteOwnerDatabases, deleteProjectDatabase } from "./app-db.js";
import { audit } from "./audit.js";
import { ddb, nowIso } from "./db.js";
import { env } from "./env.js";

const s3 = new S3Client({});
const cognito = new CognitoIdentityProviderClient({});
const appsBucket = () => process.env.APPS_BUCKET_NAME || null;
const projectsBucket = () => process.env.BUCKET_NAME || null;

async function deletePrefix(bucket: string, prefix: string): Promise<number> {
  let removed = 0;
  let token: string | undefined;
  do {
    const listed = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    const objects = (listed.Contents ?? []).map((o) => ({ Key: o.Key! }));
    if (objects.length) await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects, Quiet: true } }));
    removed += objects.length;
    token = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (token);
  return removed;
}

/** Takes a published app offline (files, CDN cache, staff listing). No-op when not published. */
async function takeDown(sub: string, projectId: string, slug: string | undefined) {
  const bucket = appsBucket();
  if (!slug || !bucket) return;
  await deletePrefix(bucket, `${slug}/`);
  if (env.appsDistributionIdOrNull) {
    await new CloudFrontClient({})
      .send(new CreateInvalidationCommand({ DistributionId: env.appsDistributionIdOrNull, InvalidationBatch: { CallerReference: `delete-${projectId}-${Date.now()}`, Paths: { Quantity: 1, Items: [`/${slug}/*`] } } }))
      .catch((e) => console.warn("CDN invalidation failed (files already deleted)", e));
  }
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: "PUBLISHED", SK: projectId } }));
}

/**
 * Deletes a project: takes its app offline, deletes its database, marks it deleted (it disappears
 * from the account and stops counting toward the plan's project limit) and deletes its files.
 */
export async function deleteProject(sub: string, projectId: string, actor = sub): Promise<{ database: string | null }> {
  const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.project(sub, projectId) }))).Item;
  if (!item) return { database: null };
  await takeDown(sub, projectId, item.publishedSlug as string | undefined);
  const database = await deleteProjectDatabase(sub, projectId);
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.project(sub, projectId),
      UpdateExpression: "SET deleted = :t, deletedAt = :now REMOVE publishedSlug, publishedUrl, publishedAt, publishedVersion",
      ExpressionAttributeValues: { ":t": true, ":now": nowIso() },
    }),
  );
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `PROJECT#${projectId}`, SK: "ENV" } }));
  if (projectsBucket()) await deletePrefix(projectsBucket()!, `projects/${sub}/${projectId}/`);
  await audit({ actor, action: "PROJECT_DELETE", target: projectId, details: { database } });
  return { database };
}

/**
 * Deletes an account: every project (apps, databases, files), stored tokens and environment
 * variables, the profile, and the sign-in. The email can then be used for a new account.
 */
export async function deleteAccount(sub: string, actor = sub): Promise<{ projects: number; databases: string[] }> {
  const all: Record<string, unknown>[] = [];
  let cursor: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `USER#${sub}` }, ExclusiveStartKey: cursor }));
    all.push(...(r.Items ?? []));
    cursor = r.LastEvaluatedKey;
  } while (cursor);
  const profile = all.find((i) => i.SK === "PROFILE");

  const projects = all.filter((i) => String(i.SK).startsWith("PROJECT#"));
  for (const p of projects) {
    const projectId = String(p.SK).slice("PROJECT#".length);
    await takeDown(sub, projectId, p.publishedSlug as string | undefined);
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `PROJECT#${projectId}`, SK: "ENV" } }));
  }
  const databases = await deleteOwnerDatabases(sub);
  if (projectsBucket()) await deletePrefix(projectsBucket()!, `projects/${sub}/`);

  // Everything under the account except the ledger (financial records).
  for (const i of all) {
    if (String(i.SK).startsWith("LEDGER#")) continue;
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: i.PK, SK: i.SK } }));
  }
  if (profile?.email) {
    const canonical = canonicalEmail(String(profile.email));
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `EMAILOWNER#${canonical}`, SK: "OWNER" }, ConditionExpression: "#s = :sub", ExpressionAttributeNames: { "#s": "sub" }, ExpressionAttributeValues: { ":sub": sub } })).catch(() => undefined);
  }
  await cognito.send(new AdminDeleteUserCommand({ UserPoolId: env.userPoolId, Username: sub })).catch((e: Error) => {
    if (!/UserNotFound/.test(e.name)) throw e;
  });
  await audit({ actor, action: "ACCOUNT_DELETE", target: sub, details: { projects: projects.length, databases } });
  return { projects: projects.length, databases };
}
