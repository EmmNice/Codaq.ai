import { CloudFrontClient, CreateInvalidationCommand } from "@aws-sdk/client-cloudfront";
import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { DeleteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { keys } from "@codaq/core";
import { audit } from "../lib/audit.js";
import { ddb, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { liveCaller, handler, HttpError, json, type AuthedEvent } from "../lib/http.js";
import { getProject } from "../lib/projects.js";
import { hit, HOUR } from "../lib/rate.js";
import { diagnose } from "./diagnose.js";
import { publishProject } from "../lib/publish-project.js";
export { withBeacon } from "../lib/publish-project.js";
import { projectWith } from "../lib/workspaces.js";

const s3 = new S3Client({});

/** POST /projects/{projectId}/publish: server-builds the project and uploads it to the apps CDN. */
export const main = handler(async (event: AuthedEvent) => {
  const me = await liveCaller(event);
  // The paid "Check project" scan runs here too: same browser check, scanners and Inspector access.
  if (event.routeKey === "POST /projects/{projectId}/diagnose") return json(200, { report: await diagnose(me, event) });
  const projectId = event.pathParameters?.projectId ?? "";
  // The owner or a workspace admin; the app is always the owner's (their plan, storage and address).
  const access = await projectWith(me.sub, projectId, "publish");
  const owner = access.ownerSub;
  if (event.routeKey === "DELETE /projects/{projectId}/publish") return json(200, await unpublishOwn(owner, projectId, me.sub));
  if ((await hit("PUBLISH", me.sub, HOUR)) > 20) throw new HttpError(429, "RATE_LIMITED", "Too many publishes. Try again later.");

  const { url, slug } = await publishProject(owner, projectId, me.sub);
  return json(200, { url, slug });
});

/**
 * DELETE /projects/{projectId}/publish: the owner takes their live app down. Deletes the files
 * from the apps CDN, clears its cache so the link stops working within seconds, and forgets the
 * address (publishing again gives the same address back, since it comes from the project name and id).
 */
export async function unpublishOwn(sub: string, projectId: string, actor = sub) {
  const project = (await getProject(sub, projectId)) as Awaited<ReturnType<typeof getProject>> & { publishedSlug?: string };
  const slug = project.publishedSlug;
  if (!slug) throw new HttpError(404, "NOT_PUBLISHED", "This app isn't published.");
  let removed = 0;
  let token: string | undefined;
  do {
    const listed = await s3.send(new ListObjectsV2Command({ Bucket: env.appsBucketName, Prefix: `${slug}/`, ContinuationToken: token }));
    const objects = (listed.Contents ?? []).map((o) => ({ Key: o.Key! }));
    if (objects.length) await s3.send(new DeleteObjectsCommand({ Bucket: env.appsBucketName, Delete: { Objects: objects } }));
    removed += objects.length;
    token = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (token);
  if (env.appsDistributionIdOrNull) {
    await new CloudFrontClient({})
      .send(new CreateInvalidationCommand({ DistributionId: env.appsDistributionIdOrNull, InvalidationBatch: { CallerReference: `unpublish-${projectId}-${Date.now()}`, Paths: { Quantity: 1, Items: [`/${slug}/*`] } } }))
      .catch((e) => console.warn("CDN invalidation failed (files already deleted)", e));
  }
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.project(sub, projectId),
      UpdateExpression: "REMOVE publishedSlug, publishedUrl, publishedAt, publishedVersion SET unpublishedAt = :now",
      ExpressionAttributeValues: { ":now": nowIso() },
    }),
  );
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: "PUBLISHED", SK: projectId } }));
  await audit({ actor, action: "UNPUBLISH", target: projectId, details: { slug, objects: removed, ...(actor !== sub ? { owner: sub } : {}) } });
  return { ok: true, removedFiles: removed };
}
