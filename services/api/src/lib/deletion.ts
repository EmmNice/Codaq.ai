/**
 * Deleting projects and accounts.
 *
 * Accounts are deleted in two steps:
 *   1. requestAccountDeletion: the account is closed at once (sign-in disabled, every session and
 *      live connection ended, published apps taken offline, subscription set to cancel, database
 *      tokens refused) but its data is kept for ACCOUNT_DELETION_GRACE_DAYS so support can restore
 *      it (restoreAccount). Its login email is released so the person can register again.
 *   2. purgeAccount: after the grace period (hourly job), or as soon as a NEW account with the same
 *      email is verified, everything is wiped for good: projects, apps, databases, files, tokens,
 *      tickets, sessions, the profile and the sign-in. Ledger entries are kept (financial records).
 *
 * Isolation: every record belongs to the account's Cognito sub, never to its email. A new account
 * with the same email gets a new sub, so nothing of the old account is reachable from it even
 * before the purge finishes.
 */
import {
  AdminDeleteUserCommand,
  AdminDisableUserCommand,
  AdminEnableUserCommand,
  AdminGetUserCommand,
  AdminUpdateUserAttributesCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { CloudFrontClient, CreateInvalidationCommand } from "@aws-sdk/client-cloudfront";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ACCOUNT_DELETION_GRACE_DAYS, accountClosed, accountRestored, canonicalEmail, keys, type AccountStatus } from "@codaq/core";
import { emailLinks, sendEmail } from "./email.js";
import { deleteOwnerDatabases, deleteProjectDatabase } from "./app-db.js";
import { audit } from "./audit.js";
import { ddb, nowIso } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";
import { purgeWorkspacesOf } from "./workspaces.js";
import { appSecret } from "./secrets.js";
import { Stripe } from "./stripe.js";

const s3 = new S3Client({});
const cognito = new CognitoIdentityProviderClient({});
const appsBucket = () => process.env.APPS_BUCKET_NAME || null;
const projectsBucket = () => process.env.BUCKET_NAME || null;

/** Queue of accounts waiting to be purged, ordered by purge time. */
const queueKey = (purgeAfter: string, sub: string) => ({ PK: "ACCOUNTDELETION", SK: `${purgeAfter}#${sub}` });
/** The sign-in email a closed account is moved to, so the real email is free to register again. */
const tombstoneEmail = (sub: string) => `deleted+${sub}@accounts.codaq.invalid`;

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

async function queryAll(input: ConstructorParameters<typeof QueryCommand>[0]): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let cursor: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(new QueryCommand({ ...input, ExclusiveStartKey: cursor }));
    out.push(...(r.Items ?? []));
    cursor = r.LastEvaluatedKey;
  } while (cursor);
  return out;
}

const deleteItems = async (items: Record<string, unknown>[]) => {
  for (const i of items) await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: i.PK, SK: i.SK } }));
};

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
  await ddb.send(
    new UpdateCommand({ TableName: env.tableName, Key: keys.project(sub, projectId), UpdateExpression: "REMOVE publishedSlug, publishedUrl, publishedAt, publishedVersion", ConditionExpression: "attribute_exists(PK)" }),
  ).catch(() => undefined);
}

/** Ends every live editor connection of an account (WebSocket). */
async function dropConnections(sub: string) {
  const conns = await queryAll({ TableName: env.tableName, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :u AND begins_with(GSI1SK, :c)", ExpressionAttributeValues: { ":u": `USER#${sub}`, ":c": "CONN#" } });
  for (const c of conns) await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: keys.connection(String(c.GSI1SK).slice("CONN#".length)) })).catch(() => undefined);
}

/** Best-effort Stripe change (no-op when billing isn't configured). */
async function stripe(action: (s: Stripe) => Promise<unknown>) {
  if (!process.env.APP_SECRET_ARN) return;
  try {
    const key = (await appSecret()).stripeSecretKey;
    if (key) await action(new Stripe(key));
  } catch (e) {
    console.warn("stripe update failed", (e as Error).message);
  }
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
    new UpdateCommand({ TableName: env.tableName, Key: keys.project(sub, projectId), UpdateExpression: "SET deleted = :t, deletedAt = :now", ExpressionAttributeValues: { ":t": true, ":now": nowIso() } }),
  );
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `PROJECT#${projectId}`, SK: "ENV" } }));
  if (projectsBucket()) await deletePrefix(projectsBucket()!, `projects/${sub}/${projectId}/`);
  await audit({ actor, action: "PROJECT_DELETE", target: projectId, details: { database } });
  return { database };
}

// ───────────────────────── Step 1: close (restorable) ─────────────────────────

export async function requestAccountDeletion(sub: string, actor = sub): Promise<{ purgeAfter: string }> {
  const profile = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.user(sub), ConsistentRead: true }))).Item;
  if (!profile) throw new HttpError(404, "PROFILE_NOT_FOUND");
  if (profile.status === "PENDING_DELETION") return { purgeAfter: String(profile.purgeAfter) };
  const now = nowIso();
  const purgeAfter = new Date(Date.now() + ACCOUNT_DELETION_GRACE_DAYS * 86_400_000).toISOString();

  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.user(sub),
      UpdateExpression: "SET #s = :pd, statusBeforeDeletion = :prev, deletionRequestedAt = :now, deletionRequestedBy = :actor, purgeAfter = :pa, updatedAt = :now",
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":pd": "PENDING_DELETION", ":prev": profile.status ?? "ACTIVE", ":now": now, ":actor": actor, ":pa": purgeAfter },
    }),
  );
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...queueKey(purgeAfter, sub), type: "ACCOUNT_DELETION", sub, email: profile.email, requestedAt: now, purgeAfter } }));

  // Close access now: sign-in, sessions, live connections.
  await cognito.send(new AdminDisableUserCommand({ UserPoolId: env.userPoolId, Username: sub })).catch(warnUnlessMissing);
  await cognito.send(new AdminUserGlobalSignOutCommand({ UserPoolId: env.userPoolId, Username: sub })).catch(warnUnlessMissing);
  // Free the email for a new registration; the real email stays on the profile for a restore.
  await cognito
    .send(new AdminUpdateUserAttributesCommand({ UserPoolId: env.userPoolId, Username: sub, UserAttributes: [{ Name: "email", Value: tombstoneEmail(sub) }, { Name: "email_verified", Value: "true" }] }))
    .catch(warnUnlessMissing);
  await dropConnections(sub);

  // Published apps go offline (they can be republished after a restore).
  const projects = await queryAll({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)", ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":p": "PROJECT#" } });
  for (const p of projects) await takeDown(sub, String(p.SK).slice("PROJECT#".length), p.publishedSlug as string | undefined);

  if (profile.stripeSubscriptionId) await stripe((s) => s.request("POST", `/subscriptions/${profile.stripeSubscriptionId}`, { cancel_at_period_end: "true" }));
  await sendEmail({ to: String(profile.email), category: "security", content: accountClosed({ purgeAfterIso: purgeAfter }, emailLinks()), idempotencyKey: `closed-${sub}-${now}` }).catch(() => undefined);
  await audit({ actor, action: "ACCOUNT_DELETION_REQUESTED", target: sub, details: { purgeAfter } });
  return { purgeAfter };
}

function warnUnlessMissing(e: Error) {
  if (!/UserNotFound/.test(e.name)) console.warn("cognito update failed", e.name, e.message);
}

/** Support restores a closed account within the grace period. */
export async function restoreAccount(sub: string, actor: string): Promise<{ status: AccountStatus }> {
  const profile = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.user(sub), ConsistentRead: true }))).Item;
  if (!profile) throw new HttpError(404, "USER_NOT_FOUND", "This account has already been permanently deleted and can't be restored.");
  if (profile.status !== "PENDING_DELETION") throw new HttpError(400, "NOT_PENDING_DELETION", "This account isn't waiting to be deleted.");
  if (profile.supersededBy) throw new HttpError(409, "REPLACED", "A new account was created with this email, so this one is being permanently deleted.");
  const email = String(profile.email);

  // The email must still be free: no other sign-in may hold it (e.g. an unverified new sign-up).
  const holders = await cognito.send(new ListUsersCommand({ UserPoolId: env.userPoolId, Filter: `email = "${email.replace(/"/g, "")}"`, Limit: 5 }));
  const other = (holders.Users ?? []).find((u) => u.Username !== sub && u.Attributes?.find((a) => a.Name === "sub")?.Value !== sub);
  if (other) throw new HttpError(409, "EMAIL_IN_USE", "Someone has started a new sign-up with this email. It must be removed before this account can be restored.");

  const status = (profile.statusBeforeDeletion as AccountStatus | undefined) ?? "ACTIVE";
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.user(sub),
      UpdateExpression: "SET #s = :st, updatedAt = :now, restoredAt = :now, restoredBy = :actor REMOVE statusBeforeDeletion, deletionRequestedAt, deletionRequestedBy, purgeAfter",
      ConditionExpression: "#s = :pd AND attribute_not_exists(supersededBy)",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":st": status, ":pd": "PENDING_DELETION", ":now": nowIso(), ":actor": actor },
    }),
  );
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: queueKey(String(profile.purgeAfter), sub) }));
  await cognito.send(new AdminUpdateUserAttributesCommand({ UserPoolId: env.userPoolId, Username: sub, UserAttributes: [{ Name: "email", Value: email }, { Name: "email_verified", Value: "true" }] }));
  if (status === "ACTIVE" || status === "PAUSED" || status === "FLAGGED_FOR_FRAUD") await cognito.send(new AdminEnableUserCommand({ UserPoolId: env.userPoolId, Username: sub }));
  if (profile.stripeSubscriptionId) await stripe((s) => s.request("POST", `/subscriptions/${profile.stripeSubscriptionId}`, { cancel_at_period_end: "false" }));
  await sendEmail({ to: email, category: "support", content: accountRestored({}, emailLinks()), idempotencyKey: `restored-${sub}-${Date.now()}` }).catch(() => undefined);
  await audit({ actor, action: "ACCOUNT_RESTORED", target: sub, details: { status } });
  return { status };
}

/**
 * A new account with this email was just verified: the old, closed account is cut loose from
 * the email at once (so the new profile can be created) and purged in the background.
 */
export async function supersedeDeletedAccount(oldSub: string, newSub: string): Promise<void> {
  const profile = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.user(oldSub), ConsistentRead: true }))).Item;
  if (!profile || profile.status !== "PENDING_DELETION") throw new Error("Only an account waiting to be deleted can be replaced.");
  const now = nowIso();
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.user(oldSub),
      UpdateExpression: "SET supersededBy = :n, purgeAfter = :now, updatedAt = :now REMOVE GSI1PK, GSI1SK",
      ExpressionAttributeValues: { ":n": newSub, ":now": now },
    }),
  );
  if (profile.purgeAfter) await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: queueKey(String(profile.purgeAfter), oldSub) }));
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...queueKey(now, oldSub), type: "ACCOUNT_DELETION", sub: oldSub, requestedAt: now, purgeAfter: now, reason: "replaced" } }));
  const canonical = canonicalEmail(String(profile.email));
  await ddb
    .send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `EMAILOWNER#${canonical}`, SK: "OWNER" }, ConditionExpression: "#s = :old", ExpressionAttributeNames: { "#s": "sub" }, ExpressionAttributeValues: { ":old": oldSub } }))
    .catch(() => undefined);
  await audit({ actor: newSub, action: "ACCOUNT_REPLACED", target: oldSub, details: { newSub } });
  // Purge now in the background (the sign-up trigger must answer within seconds).
  if (process.env.ACCOUNT_PURGE_FUNCTION) {
    await new LambdaClient({})
      .send(new InvokeCommand({ FunctionName: process.env.ACCOUNT_PURGE_FUNCTION, InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ sub: oldSub })) }))
      .catch((e) => console.warn("purge invoke failed; the hourly job will purge it", (e as Error).message));
  }
}

// ───────────────────────── Step 2: wipe (permanent) ─────────────────────────

export async function purgeAccount(sub: string, actor = "system"): Promise<{ projects: number; databases: string[] }> {
  const all = await queryAll({ TableName: env.tableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `USER#${sub}` } });
  const profile = all.find((i) => i.SK === "PROFILE");

  const projects = all.filter((i) => String(i.SK).startsWith("PROJECT#"));
  for (const p of projects) {
    const projectId = String(p.SK).slice("PROJECT#".length);
    await takeDown(sub, projectId, p.publishedSlug as string | undefined);
    // Everything stored under the project: history (GEN#), deploy records, env, database record.
    await deleteItems(await queryAll({ TableName: env.tableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `PROJECT#${projectId}` } }));
  }
  const databases = await deleteOwnerDatabases(sub);
  if (projectsBucket()) await deletePrefix(projectsBucket()!, `projects/${sub}/`);
  // Workspaces it owns (members lose access) and its memberships in others.
  await purgeWorkspacesOf(sub);

  // Support conversations of this account (indexed on GSI1 under the account).
  const tickets = await queryAll({ TableName: env.tableName, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :u AND begins_with(GSI1SK, :t)", ExpressionAttributeValues: { ":u": `USER#${sub}`, ":t": "TICKET#" } });
  for (const t of tickets) {
    if (t.sub !== sub) continue; // only this account's own tickets, never anyone else's
    await deleteItems(await queryAll({ TableName: env.tableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": String(t.PK) } }));
  }
  await dropConnections(sub);
  if (profile?.stripeCustomerId) {
    if (profile.stripeSubscriptionId) await stripe((s) => s.request("DELETE", `/subscriptions/${profile.stripeSubscriptionId}`));
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: keys.stripeCustomer(String(profile.stripeCustomerId)) })).catch(() => undefined);
  }

  // Everything under the account except the ledger (financial records).
  await deleteItems(all.filter((i) => !String(i.SK).startsWith("LEDGER#")));
  if (profile?.email) {
    const canonical = canonicalEmail(String(profile.email));
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `EMAILOWNER#${canonical}`, SK: "OWNER" }, ConditionExpression: "#s = :sub", ExpressionAttributeNames: { "#s": "sub" }, ExpressionAttributeValues: { ":sub": sub } })).catch(() => undefined);
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `PENDING#${canonical}`, SK: "SIGNUP" }, ConditionExpression: "email = :e", ExpressionAttributeValues: { ":e": String(profile.email).toLowerCase() } })).catch(() => undefined);
  }
  if (profile?.purgeAfter) await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: queueKey(String(profile.purgeAfter), sub) })).catch(() => undefined);
  if (profile?.username) await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `USERNAME#${profile.username}`, SK: "OWNER" }, ConditionExpression: "#s = :sub", ExpressionAttributeNames: { "#s": "sub" }, ExpressionAttributeValues: { ":sub": sub } })).catch(() => undefined);
  await cognito.send(new AdminDeleteUserCommand({ UserPoolId: env.userPoolId, Username: sub })).catch((e: Error) => {
    if (!/UserNotFound/.test(e.name)) throw e;
  });
  await audit({ actor, action: "ACCOUNT_PURGED", target: sub, details: { projects: projects.length, databases } });
  return { projects: projects.length, databases };
}

/** Accounts whose grace period is over (or that were replaced), oldest first. */
export async function dueForPurge(now = nowIso()): Promise<string[]> {
  const items = await queryAll({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND SK <= :now", ExpressionAttributeValues: { ":pk": "ACCOUNTDELETION", ":now": `${now}#~` } });
  return [...new Set(items.map((i) => String(i.sub)))];
}

/** Hard-deletes now. Kept for the test harnesses; customer flows use requestAccountDeletion. */
export const deleteAccount = purgeAccount;

/** Is this account allowed to use Codaq right now? Closed and banned accounts are not. */
export function isLiveStatus(status: string | undefined): boolean {
  return status !== "PENDING_DELETION" && status !== "BANNED";
}

export { tombstoneEmail };
