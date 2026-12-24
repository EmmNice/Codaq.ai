import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { keys } from "@codaq/core";
import { ddb, newId, nowIso, queryFill } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";

const s3 = new S3Client({});

export type FileMap = Record<string, string>;

export interface Project {
  projectId: string;
  sub: string;
  name: string;
  description?: string;
  version: number;
  fileCount: number;
  createdAt: string;
  updatedAt: string;
  lastModel?: string;
}

export const LIMITS = {
  maxFiles: 200,
  maxFileBytes: 200_000,
  maxProjectBytes: 2_000_000,
  maxProjectsFree: 10,
  maxProjectsPaid: 200,
};

export function validatePath(path: string): string {
  const p = path.trim().replace(/^\.?\/+/, "");
  if (!p || p.length > 200 || p.includes("..") || p.startsWith("/") || /[\0<>:"|?*\\]/.test(p) || p.startsWith(".git/")) {
    throw new HttpError(400, "INVALID_PATH", `Invalid file path: ${path}`);
  }
  return p;
}

export function validateFiles(files: FileMap): FileMap {
  const entries = Object.entries(files);
  if (entries.length > LIMITS.maxFiles) throw new HttpError(400, "TOO_MANY_FILES");
  let total = 0;
  const out: FileMap = {};
  for (const [path, content] of entries) {
    const bytes = Buffer.byteLength(content);
    if (bytes > LIMITS.maxFileBytes) throw new HttpError(400, "FILE_TOO_LARGE", `${path} is too large`);
    total += bytes;
    out[validatePath(path)] = content;
  }
  if (total > LIMITS.maxProjectBytes) throw new HttpError(400, "PROJECT_TOO_LARGE");
  return out;
}

const objectKey = (sub: string, projectId: string, version: number | "latest") =>
  `projects/${sub}/${projectId}/${version === "latest" ? "latest" : `v${String(version).padStart(6, "0")}`}.json`;

export async function getProject(sub: string, projectId: string): Promise<Project> {
  const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.project(sub, projectId) }));
  if (!res.Item || res.Item.deleted) throw new HttpError(404, "PROJECT_NOT_FOUND");
  return res.Item as Project;
}

export async function listProjects(sub: string): Promise<Project[]> {
  // Every page (a query page stops at 1 MB), so the project limit and lists see all projects.
  const res = await queryFill(
    {
      TableName: env.tableName,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)",
      FilterExpression: "attribute_not_exists(deleted)",
      ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":p": "PROJECT#" },
    },
    Number.POSITIVE_INFINITY,
    20,
  );
  return (res.items as unknown as Project[]).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function createProject(sub: string, name: string, description: string | undefined, maxProjects: number) {
  const existing = await listProjects(sub);
  if (existing.length >= maxProjects) throw new HttpError(403, "PROJECT_LIMIT", "Project limit reached for your plan.");
  const projectId = newId();
  const iso = nowIso();
  const item: Project & Record<string, unknown> = {
    ...keys.project(sub, projectId),
    GSI1PK: `PROJECT#${projectId}`,
    GSI1SK: "META",
    // Global newest-first listing for the staff console (Projects & deployments).
    GSI2PK: "PROJECTS",
    GSI2SK: `${iso}#${projectId}`,
    type: "PROJECT",
    projectId,
    sub,
    name,
    description,
    version: 0,
    fileCount: 0,
    createdAt: iso,
    updatedAt: iso,
  };
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: item }));
  await putFiles(sub, projectId, {}, 0);
  return item as Project;
}

export async function getFiles(sub: string, projectId: string): Promise<FileMap> {
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: env.bucketName, Key: objectKey(sub, projectId, "latest") }));
    return JSON.parse(await res.Body!.transformToString()) as FileMap;
  } catch (e) {
    if ((e as { name?: string }).name === "NoSuchKey") return {};
    throw e;
  }
}

async function putFiles(sub: string, projectId: string, files: FileMap, version: number) {
  const body = JSON.stringify(files);
  await Promise.all(
    [objectKey(sub, projectId, version), objectKey(sub, projectId, "latest")].map((Key) =>
      s3.send(
        new PutObjectCommand({ Bucket: env.bucketName, Key, Body: body, ContentType: "application/json", ServerSideEncryption: "AES256" }),
      ),
    ),
  );
}

/** Someone else saved the project since `expectedVersion` was read. */
export class VersionConflictError extends Error {
  constructor(readonly expectedVersion: number) {
    super(`Project changed since version ${expectedVersion}`);
  }
}

/**
 * Saves a new immutable version (every AI change is a restorable checkpoint).
 * With `expectedVersion`, the save only succeeds if the project is still at that version
 * (optimistic concurrency); otherwise it throws VersionConflictError and nothing is written.
 */
export async function saveVersion(sub: string, projectId: string, files: FileMap, meta: { model?: string; expectedVersion?: number } = {}) {
  const clean = validateFiles(files);
  const guarded = meta.expectedVersion !== undefined;
  let res;
  try {
    res = await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: keys.project(sub, projectId),
        UpdateExpression: "SET version = version + :one, fileCount = :fc, updatedAt = :now, lastModel = :m",
        ConditionExpression: guarded ? "attribute_exists(PK) AND version = :ev" : "attribute_exists(PK)",
        ExpressionAttributeValues: {
          ":one": 1,
          ":fc": Object.keys(clean).length,
          ":now": nowIso(),
          ":m": meta.model ?? null,
          ...(guarded ? { ":ev": meta.expectedVersion } : {}),
        },
        ReturnValues: "UPDATED_NEW",
      }),
    );
  } catch (e) {
    if (guarded && (e as { name?: string }).name === "ConditionalCheckFailedException") throw new VersionConflictError(meta.expectedVersion!);
    throw e;
  }
  const version = Number(res.Attributes?.version);
  await putFiles(sub, projectId, clean, version);
  return version;
}

export async function getVersionFiles(sub: string, projectId: string, version: number): Promise<FileMap> {
  const res = await s3.send(new GetObjectCommand({ Bucket: env.bucketName, Key: objectKey(sub, projectId, version) }));
  return JSON.parse(await res.Body!.transformToString()) as FileMap;
}

export async function renameProject(sub: string, projectId: string, name: string) {
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.project(sub, projectId),
      UpdateExpression: "SET #n = :n",
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeNames: { "#n": "name" },
      ExpressionAttributeValues: { ":n": name.slice(0, 80) },
    }),
  );
}
