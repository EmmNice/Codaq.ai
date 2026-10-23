import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { isPaidPlan, keys } from "@codaq/core";
import { z } from "zod";
import { audit } from "../lib/audit.js";
import { ddb, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { caller, handler, HttpError, json, parseBody, type AuthedEvent } from "../lib/http.js";
import { getProfile } from "../lib/ledger.js";
import { getProject } from "../lib/projects.js";
import { hit, HOUR } from "../lib/rate.js";

const s3 = new S3Client({});
const Body = z.object({ html: z.string().min(50).max(5_000_000) });
const FREE_PUBLISH_LIMIT = 3;

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/[\s_]+/g, "-")
      .replace(/-+/g, "-")
      .slice(0, 40)
      .replace(/^-|-$/g, "") || "app"
  );
}

/** POST /projects/{projectId}/publish — uploads the built single-file app to the apps CDN. */
export const main = handler(async (event: AuthedEvent) => {
  const me = caller(event);
  const projectId = event.pathParameters?.projectId ?? "";
  const { html } = parseBody(event, Body);
  if ((await hit("PUBLISH", me.sub, HOUR)) > 20) throw new HttpError(429, "RATE_LIMITED", "Too many publishes. Try again later.");

  const [profile, project] = await Promise.all([getProfile(me.sub), getProject(me.sub, projectId)]);
  if (!profile || profile.status !== "ACTIVE") throw new HttpError(403, "ACCOUNT_BLOCKED");

  const p = project as typeof project & { publishedSlug?: string };
  if (!p.publishedSlug && !isPaidPlan(profile.plan)) {
    const published = await ddb.send(
      new QueryCommand({
        TableName: env.tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)",
        FilterExpression: "attribute_exists(publishedSlug)",
        ExpressionAttributeValues: { ":pk": `USER#${me.sub}`, ":p": "PROJECT#" },
      }),
    );
    if ((published.Count ?? 0) >= FREE_PUBLISH_LIMIT) {
      throw new HttpError(403, "PUBLISH_LIMIT", `Free accounts can publish up to ${FREE_PUBLISH_LIMIT} apps. Upgrade to publish more.`);
    }
  }

  const slug = p.publishedSlug ?? `${slugify(project.name)}-${projectId.slice(0, 6)}`;
  await s3.send(
    new PutObjectCommand({
      Bucket: env.appsBucketName,
      Key: `${slug}/index.html`,
      Body: html,
      ContentType: "text/html; charset=utf-8",
      CacheControl: "public, max-age=60",
      Metadata: { owner: me.sub, project: projectId },
    }),
  );
  const url = `${env.appsBaseUrl}/${slug}/`;
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.project(me.sub, projectId),
      UpdateExpression: "SET publishedSlug = :s, publishedUrl = :u, publishedAt = :now, publishedVersion = :v",
      ExpressionAttributeValues: { ":s": slug, ":u": url, ":now": nowIso(), ":v": project.version },
    }),
  );
  await audit({ actor: me.sub, action: "PUBLISH", target: projectId, details: { slug, bytes: html.length } });
  return json(200, { url, slug });
});
