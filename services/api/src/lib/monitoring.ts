/**
 * Monitoring Agent storage and the incident lifecycle.
 *
 *   MONITORED / <projectId>                   { ownerSub, enabledAt, lastScanAt }   (projects to watch)
 *   PROJECT#<projectId> / INCIDENT#<iso>#<id> Incident                              (kept 90 days)
 *   PROJECT#<projectId> / MONSIG#<hash>       { signature, incidentSk }             (an error already handled, 7 days)
 *   PROJECT#<projectId> / MONDAY#<yyyy-mm-dd> { fixes, chargedMicro }               (the day's limits, 40 days)
 *
 * The scheduled sweep (jobs/monitoring.ts) opens incidents and starts the worker; the worker
 * reports the outcome back with finishIncident.
 */
import { createHash } from "node:crypto";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { incidentHeadline, monitoringIncident, normalizeMonitoringSettings, type Incident, type IncidentStatus, type MonitoringPolicy, type MonitoringSettings } from "@codaq/core";
import { ddb, newId, nowIso, ttlIn } from "./db.js";
import { emailLinks, sendEmail } from "./email.js";
import { env } from "./env.js";

const DAY_S = 86_400;
const projectPk = (projectId: string) => `PROJECT#${projectId}`;
export const utcDay = (d = new Date()) => d.toISOString().slice(0, 10);
const sigKey = (signature: string) => createHash("sha256").update(signature).digest("hex").slice(0, 24);

/** Turns watching on or off for a project (the owner's settings live on the project item). */
export async function setMonitored(ownerSub: string, projectId: string, settings: MonitoringSettings): Promise<void> {
  if (settings.enabled) {
    await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: { PK: "MONITORED", SK: projectId },
        UpdateExpression: "SET ownerSub = :o, enabledAt = if_not_exists(enabledAt, :now), updatedAt = :now",
        ExpressionAttributeValues: { ":o": ownerSub, ":now": nowIso() },
      }),
    );
  } else {
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: "MONITORED", SK: projectId } }));
  }
}

export async function listMonitored(): Promise<{ projectId: string; ownerSub: string; lastScanAt?: string }[]> {
  const out: { projectId: string; ownerSub: string; lastScanAt?: string }[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :p", ExpressionAttributeValues: { ":p": "MONITORED" }, ExclusiveStartKey: start }));
    for (const i of r.Items ?? []) out.push({ projectId: String(i.SK), ownerSub: String(i.ownerSub), ...(i.lastScanAt ? { lastScanAt: String(i.lastScanAt) } : {}) });
    start = r.LastEvaluatedKey;
  } while (start);
  return out;
}

export async function markScanned(projectId: string): Promise<void> {
  await ddb
    .send(new UpdateCommand({ TableName: env.tableName, Key: { PK: "MONITORED", SK: projectId }, UpdateExpression: "SET lastScanAt = :now", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":now": nowIso() } }))
    .catch(() => undefined);
}

export function settingsOf(project: { monitoring?: Partial<MonitoringSettings> } | null | undefined, policy: MonitoringPolicy): MonitoringSettings {
  return normalizeMonitoringSettings(project?.monitoring, policy);
}

/** Error samples from the published app's beacon (lib/app-analytics.ts), newest first. */
export async function recentErrorSamples(projectId: string, sinceIso: string): Promise<{ message: string; path: string; at: string }[]> {
  const r = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      KeyConditionExpression: "PK = :pk AND SK > :s",
      ExpressionAttributeValues: { ":pk": `APPSTATS#${projectId}`, ":s": `ERR#${sinceIso}` },
      ScanIndexForward: false,
      Limit: 200,
    }),
  );
  return (r.Items ?? []).filter((i) => String(i.SK).startsWith("ERR#")).map((i) => ({ message: String(i.message ?? ""), path: String(i.path ?? "/"), at: String(i.SK).split("#")[1]! }));
}

export async function handledSignatures(projectId: string): Promise<Set<string>> {
  const r = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :s)", ExpressionAttributeValues: { ":pk": projectPk(projectId), ":s": "MONSIG#" }, ProjectionExpression: "signature" }));
  return new Set((r.Items ?? []).map((i) => String(i.signature)));
}

export async function dayUsage(projectId: string, day = utcDay()): Promise<{ fixes: number; chargedMicro: number }> {
  const i = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: projectPk(projectId), SK: `MONDAY#${day}` }, ConsistentRead: true }))).Item;
  return { fixes: Number(i?.fixes ?? 0), chargedMicro: Number(i?.chargedMicro ?? 0) };
}

/**
 * Opens an incident for an error. False if another sweep already took this error (the handled
 * marker is written with a condition, so two overlapping sweeps can't both start a fix).
 */
export async function openIncident(input: { projectId: string; signature: string; message: string; path: string; count: number; generationId: string; model: string }): Promise<Incident | null> {
  const at = nowIso();
  const sk = `INCIDENT#${at}#${newId().slice(0, 8)}`;
  try {
    await ddb.send(
      new PutCommand({
        TableName: env.tableName,
        Item: { PK: projectPk(input.projectId), SK: `MONSIG#${sigKey(input.signature)}`, signature: input.signature, incidentSk: sk, ttl: ttlIn(7 * DAY_S) },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );
  } catch (e) {
    if ((e as { name?: string }).name === "ConditionalCheckFailedException") return null;
    throw e;
  }
  const incident: Incident = {
    incidentId: sk.slice("INCIDENT#".length),
    projectId: input.projectId,
    signature: input.signature,
    message: input.message,
    path: input.path,
    count: input.count,
    status: "investigating",
    generationId: input.generationId,
    model: input.model,
    createdAt: at,
    updatedAt: at,
  };
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { PK: projectPk(input.projectId), SK: sk, type: "INCIDENT", ...incident, ttl: ttlIn(90 * DAY_S) } }));
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: { PK: projectPk(input.projectId), SK: `MONDAY#${utcDay()}` },
      UpdateExpression: "ADD fixes :one SET #ttl = if_not_exists(#ttl, :ttl)",
      ExpressionAttributeNames: { "#ttl": "ttl" },
      ExpressionAttributeValues: { ":one": 1, ":ttl": ttlIn(40 * DAY_S) },
    }),
  );
  return incident;
}

export async function getIncident(projectId: string, incidentId: string): Promise<Incident | null> {
  const i = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: projectPk(projectId), SK: `INCIDENT#${incidentId}` } }))).Item;
  return (i as Incident | undefined) ?? null;
}

export async function listIncidents(projectId: string, limit = 10): Promise<Incident[]> {
  const r = await ddb.send(
    new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :s)", ExpressionAttributeValues: { ":pk": projectPk(projectId), ":s": "INCIDENT#" }, ScanIndexForward: false, Limit: limit }),
  );
  return (r.Items ?? []).map(({ PK: _pk, SK: _sk, ttl: _t, type: _ty, ...rest }) => rest as Incident);
}

/** Records the outcome and the charge (the charge counts toward the app's daily budget). */
export async function updateIncident(projectId: string, incidentId: string, patch: Partial<Pick<Incident, "status" | "summary" | "checks" | "chargedMicro" | "publishedVersion" | "draftId">>): Promise<Incident | null> {
  const fields = Object.entries({ ...patch, updatedAt: nowIso() }).filter(([, v]) => v !== undefined);
  const r = await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: { PK: projectPk(projectId), SK: `INCIDENT#${incidentId}` },
      UpdateExpression: `SET ${fields.map((_, i) => `#k${i} = :v${i}`).join(", ")}`,
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeNames: Object.fromEntries(fields.map(([k], i) => [`#k${i}`, k])),
      ExpressionAttributeValues: Object.fromEntries(fields.map(([, v], i) => [`:v${i}`, v])),
      ReturnValues: "ALL_NEW",
    }),
  ).catch(() => null);
  if (patch.chargedMicro) {
    await ddb
      .send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: { PK: projectPk(projectId), SK: `MONDAY#${utcDay()}` },
          UpdateExpression: "ADD chargedMicro :c SET #ttl = if_not_exists(#ttl, :ttl)",
          ExpressionAttributeNames: { "#ttl": "ttl" },
          ExpressionAttributeValues: { ":c": patch.chargedMicro, ":ttl": ttlIn(40 * DAY_S) },
        }),
      )
      .catch(() => undefined);
  }
  return (r?.Attributes as Incident | undefined) ?? null;
}

/** Emails the owner what happened. Owners turn this off by turning the agent off. */
export async function emailIncident(input: { to: string; incident: Incident; projectName: string; liveUrl?: string }): Promise<void> {
  const i = input.incident;
  if (i.status === "investigating" || i.status === "skipped") return;
  const links = emailLinks();
  await sendEmail({
    to: input.to,
    content: monitoringIncident(
      {
        projectName: input.projectName,
        headline: incidentHeadline(i),
        error: i.message,
        path: i.path,
        count: i.count,
        outcome: i.status as Exclude<IncidentStatus, "investigating" | "skipped">,
        summary: i.summary,
        checks: i.checks,
        costUsd: `$${((i.chargedMicro ?? 0) / 1e6).toFixed(2)}`,
        projectUrl: `${links.appUrl}/workspace?p=${i.projectId}`,
        ...(input.liveUrl ? { liveUrl: input.liveUrl } : {}),
      },
      links,
    ),
    category: "noreply",
    idempotencyKey: `incident#${i.projectId}#${i.incidentId}`,
  }).catch((e) => console.warn("incident email failed", (e as Error).message));
}
