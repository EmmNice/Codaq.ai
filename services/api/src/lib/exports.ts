/**
 * Bulk "Export apps": every project the user owns, zipped on the server into one folder, stored
 * for 7 days (an S3 lifecycle rule deletes it), then the user gets an email and a notification.
 * The download link opens the Codaq site, which asks the API for a short-lived signed URL, so the
 * link only works for the signed-in owner and stops working after 7 days.
 *
 *   EXPORT item: USER#<sub> / EXPORT#<id>  { status: pending | ready | failed, count, bytes, expiresAt }
 *   File:        projects bucket, exports/<sub>/<id>.zip
 */
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { EXPORT_TTL_DAYS, exportReady, keys } from "@codaq/core";
import { strToU8, zipSync } from "fflate";
import { ddb, newId, nowIso, ttlIn } from "./db.js";
import { emailLinks, sendEmail } from "./email.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";
import { notify } from "./notifications.js";
import { getFiles, listProjects } from "./projects.js";
import { getProfile } from "./ledger.js";

const s3 = new S3Client({});
const lambda = new LambdaClient({});
const objectKey = (sub: string, id: string) => `exports/${sub}/${id}.zip`;

export async function startExport(sub: string): Promise<{ exportId: string; status: "pending" }> {
  const fn = process.env.EXPORT_FUNCTION;
  if (!fn) throw new HttpError(503, "NOT_CONFIGURED", "Exports aren't available right now.");
  const id = newId();
  const now = nowIso();
  const expiresAt = new Date(Date.now() + EXPORT_TTL_DAYS * 86_400_000).toISOString();
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...keys.exportJob(sub, id), type: "EXPORT", exportId: id, status: "pending", createdAt: now, expiresAt, ttl: ttlIn((EXPORT_TTL_DAYS + 1) * 86_400) } }));
  await lambda.send(new InvokeCommand({ FunctionName: fn, InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ sub, exportId: id })) }));
  return { exportId: id, status: "pending" };
}

export async function exportStatus(sub: string, id: string): Promise<{ exportId: string; status: string; count?: number; bytes?: number; expiresAt: string; url?: string }> {
  if (!/^[a-f0-9]{8,40}$/.test(id)) throw new HttpError(404, "EXPORT_NOT_FOUND");
  const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.exportJob(sub, id) }))).Item;
  if (!item) throw new HttpError(404, "EXPORT_NOT_FOUND", "This export doesn't exist or has expired.");
  if (new Date(String(item.expiresAt)).getTime() < Date.now()) throw new HttpError(410, "EXPORT_EXPIRED", "This export link has expired. Start a new export in Settings.");
  const base = { exportId: id, status: String(item.status), count: item.count as number | undefined, bytes: item.bytes as number | undefined, expiresAt: String(item.expiresAt) };
  if (item.status !== "ready") return base;
  // A fresh, short-lived link each time the owner asks.
  const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: env.bucketName, Key: objectKey(sub, id), ResponseContentDisposition: `attachment; filename="codaq-apps-${String(item.createdAt).slice(0, 10)}.zip"` }), { expiresIn: 600 });
  return { ...base, url };
}

const safeName = (s: string) => s.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "app";

/** The export worker (its own Lambda, invoked asynchronously). */
export async function runExport(job: { sub: string; exportId: string }): Promise<void> {
  const { sub, exportId } = job;
  const key = keys.exportJob(sub, exportId);
  try {
    const projects = await listProjects(sub);
    const tree: Record<string, Uint8Array> = {};
    let count = 0;
    for (const p of projects) {
      const files = await getFiles(sub, p.projectId);
      if (!Object.keys(files).length) continue;
      const dir = `${safeName(p.name)}-${p.projectId.slice(0, 6)}`;
      for (const [path, content] of Object.entries(files)) tree[`codaq-apps/${dir}/${path}`] = strToU8(content);
      count++;
    }
    tree["codaq-apps/README.txt"] = strToU8(
      `Your Codaq apps, exported ${nowIso().slice(0, 10)}.\n\nEach folder is one app. To run a web app: npm install, then npm run dev.\nApps with a server/ folder: install and start the server separately (see its package.json).\nSecrets you saved in Codaq are not included.\n`,
    );
    const zip = zipSync(tree, { level: 6 });
    await s3.send(new PutObjectCommand({ Bucket: env.bucketName, Key: objectKey(sub, exportId), Body: zip, ContentType: "application/zip" }));
    const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: key }))).Item ?? {};
    await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: key, UpdateExpression: "SET #s = :r, #c = :c, bytes = :b, readyAt = :t", ExpressionAttributeNames: { "#s": "status", "#c": "count" }, ExpressionAttributeValues: { ":r": "ready", ":c": count, ":b": zip.length, ":t": nowIso() } }));
    const links = emailLinks();
    const page = `${links.appUrl}/settings?tab=data&export=${exportId}`;
    const expiresOn = new Date(String(item.expiresAt ?? Date.now() + EXPORT_TTL_DAYS * 86_400_000)).toUTCString().slice(0, 16);
    await notify(sub, { kind: "export_ready", title: "Your apps are ready to download", body: `${count} app${count === 1 ? "" : "s"} in one folder. The link works until ${expiresOn}.`, url: `/settings?tab=data&export=${exportId}` });
    const profile = await getProfile(sub);
    if (profile?.email) await sendEmail({ to: profile.email, content: exportReady({ count, url: page, expiresOn }, links), category: "noreply", idempotencyKey: `export#${exportId}` });
  } catch (e) {
    console.error("export failed", { sub, exportId, error: (e as Error).message });
    await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: key, UpdateExpression: "SET #s = :f", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":f": "failed" } })).catch(() => undefined);
    await notify(sub, { kind: "system", title: "Your export didn't finish", body: "Something went wrong while preparing your apps. Try again from Settings → Data & privacy.", url: "/settings?tab=data" });
  }
}
