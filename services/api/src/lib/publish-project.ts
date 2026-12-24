/**
 * Publishing a project's saved version to the apps CDN. Used by the Publish button (http/publish.ts)
 * and by the Monitoring Agent's auto-publish. Every check runs either way: no malicious code, the
 * server-side build, a real browser render and the security gate on the exact files published.
 */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { isPaidPlan, keys } from "@codaq/core";
import type { BrowserReport } from "../agent/browser-check.js";
import { slugify } from "../deploy/slug.js";
import { buildPublishArtifact, PublishValidationError, showsBadge } from "../http/publish-build.js";
import { recordActivity } from "./activity.js";
import { audit } from "./audit.js";
import { ddb, nowIso } from "./db.js";
import { assertDeployable } from "./deploy-gate.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";
import { getProfile } from "./ledger.js";
import { requireFeature } from "./platform-config.js";
import { getFiles, getProject } from "./projects.js";
import { assertNoMaliciousCode } from "./security.js";

const s3 = new S3Client({});
const lambda = new LambdaClient({});
const FREE_PUBLISH_LIMIT = 3;

/** Maps a server-side build/validation failure to a 400 the editor can show. */
function validationError(e: unknown): never {
  if (e instanceof PublishValidationError) throw new HttpError(400, e.code, `${e.message}${e.details.length ? ` (${e.details.slice(0, 3).join("; ")})` : ""}`);
  throw e;
}

/**
 * Independently renders the built app in the browser-check Lambda. Fatal only on a clear
 * failure (nothing rendered, or a runtime error); a checker outage never blocks publishing.
 */
async function assertRenders(html: string, files: Record<string, string>): Promise<void> {
  if (!env.browserCheckFunctionOrNull) return;
  let report: BrowserReport;
  try {
    const res = await lambda.send(new InvokeCommand({ FunctionName: env.browserCheckFunctionOrNull, Payload: Buffer.from(JSON.stringify({ files })) }));
    if (res.FunctionError) return; // checker problem, not the app's fault
    report = JSON.parse(Buffer.from(res.Payload ?? []).toString()) as BrowserReport;
  } catch {
    return;
  }
  if (!report.rendered) throw new HttpError(400, "DOES_NOT_RENDER", "The app renders a blank page in the browser, so it wasn't published. Open it in the editor preview and fix the errors.");
  if (report.pageErrors.length) throw new HttpError(400, "RUNTIME_ERROR", `The app throws an error when it loads, so it wasn't published: ${report.pageErrors[0]!.split("\n")[0]}`);
}

/**
 * Visitor counts for Codaq Cloud → Monitoring: one view per page load and up to three JavaScript
 * errors, sent with sendBeacon (text/plain, so no CORS preflight; no cookies, nothing personal).
 */
export function withBeacon(html: string, projectId: string): string {
  const base = process.env.BEACON_URL;
  if (!base) return html;
  const url = JSON.stringify(`${base.replace(/\/$/, "")}/${projectId}`);
  const script = `<script>(function(){try{var u=${url},n=0;function s(t,m){try{navigator.sendBeacon&&navigator.sendBeacon(u,JSON.stringify({t:t,m:m||"",p:location.pathname+(location.hash||"").slice(0,40)}))}catch(e){}}s("v");addEventListener("error",function(e){if(n++<3)s("e",String(e.message||"Error"))});addEventListener("unhandledrejection",function(e){if(n++<3){var r=e.reason;s("e",String(r&&r.message||r||"Unhandled promise rejection"))}})}catch(e){}})();</script>`;
  return /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${script}</head>`) : `${script}${html}`;
}

/**
 * Publishes the owner's current saved version. `actor` is who asked (the owner, a workspace admin,
 * or the owner again for an automatic publish); `via` is recorded in the audit log.
 */
export async function publishProject(owner: string, projectId: string, actor: string, via: "editor" | "monitoring" = "editor"): Promise<{ url: string; slug: string; version: number }> {
  const [profile, project] = await Promise.all([getProfile(owner), getProject(owner, projectId)]);
  if (!profile || profile.status !== "ACTIVE") throw new HttpError(403, "ACCOUNT_BLOCKED");
  await requireFeature("publish");

  const p = project as typeof project & { publishedSlug?: string };
  if (!p.publishedSlug && !isPaidPlan(profile.plan)) {
    const published = await ddb.send(
      new QueryCommand({
        TableName: env.tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)",
        FilterExpression: "attribute_exists(publishedSlug)",
        ExpressionAttributeValues: { ":pk": `USER#${owner}`, ":p": "PROJECT#" },
      }),
    );
    if ((published.Count ?? 0) >= FREE_PUBLISH_LIMIT) {
      throw new HttpError(403, "PUBLISH_LIMIT", `Free accounts can publish up to ${FREE_PUBLISH_LIMIT} apps. Upgrade to publish more.`);
    }
  }

  // Build the single-file app on the server from the saved project; never trust client HTML.
  const files = await getFiles(owner, projectId);
  await assertNoMaliciousCode(actor, projectId, files, "publish");
  const { html } = (() => {
    try {
      return buildPublishArtifact(files, { badge: showsBadge(profile.plan, project as { hideBadge?: boolean }) });
    } catch (e) {
      return validationError(e);
    }
  })();
  await assertRenders(html, files);
  // Security gate on the exact files being published: Critical/High findings block.
  await assertDeployable(owner, projectId, project.version, files);

  const slug = p.publishedSlug ?? `${slugify(project.name)}-${projectId.slice(0, 6)}`;
  await s3.send(
    new PutObjectCommand({
      Bucket: env.appsBucketName,
      Key: `${slug}/index.html`,
      Body: withBeacon(html, projectId),
      ContentType: "text/html; charset=utf-8",
      CacheControl: "public, max-age=60",
      Metadata: { owner, project: projectId, ...(owner !== actor ? { publishedby: actor } : {}) },
    }),
  );
  const url = `${env.appsBaseUrl}/${slug}/`;
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.project(owner, projectId),
      UpdateExpression: "SET publishedSlug = :s, publishedUrl = :u, publishedAt = :now, publishedVersion = :v",
      ExpressionAttributeValues: { ":s": slug, ":u": url, ":now": nowIso(), ":v": project.version },
    }),
  );
  // Pointer item so staff can list every published app (and take one down if needed).
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: { PK: "PUBLISHED", SK: projectId, type: "PUBLISHED", sub: owner, projectId, projectName: project.name, slug, url, publishedAt: nowIso(), bytes: html.length, version: project.version },
    }),
  );
  await audit({ actor: actor, action: "PUBLISH", target: projectId, details: { slug, bytes: html.length, version: project.version, ...(owner !== actor ? { owner } : {}), ...(via !== "editor" ? { via } : {}) } });
  await recordActivity({ sub: actor, kind: "published", projectId, projectName: project.name, workspaceId: (project as { workspaceId?: string }).workspaceId });
  return { url, slug, version: project.version };
}
