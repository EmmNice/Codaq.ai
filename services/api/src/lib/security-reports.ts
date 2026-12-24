/**
 * Security reports, one per project version (PROJECT#<id> / SECREPORT#<version>), plus a short
 * summary on the project item (lastSecurity) so publish/deploy can check it without a scan.
 */
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { GateReport, GateStage } from "@codaq/core";
import { ddb } from "./db.js";
import { env } from "./env.js";

const sk = (version: number) => `SECREPORT#${String(version).padStart(7, "0")}`;

export interface StoredReport extends GateReport {
  projectId: string;
  projectVersion: number;
  stage: GateStage | "build" | "deploy" | "schedule";
  /** What the agent fixed automatically (free), when the scan ran during a build. */
  autoFix?: { rounds: number; fixed: number; stop?: string; rawMicro: number };
}

export async function saveSecurityReport(ownerSub: string, projectId: string, version: number, report: GateReport, extra: { stage: StoredReport["stage"]; autoFix?: StoredReport["autoFix"] }): Promise<void> {
  const item: StoredReport = { ...report, findings: report.findings.slice(0, 200), projectId, projectVersion: version, stage: extra.stage, ...(extra.autoFix ? { autoFix: extra.autoFix } : {}) };
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { PK: `PROJECT#${projectId}`, SK: sk(version), type: "SECURITY_REPORT", sub: ownerSub, ...item, ttl: Math.floor(Date.now() / 1000) + 400 * 86400 } }));
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: { PK: `USER#${ownerSub}`, SK: `PROJECT#${projectId}` },
      UpdateExpression: "SET lastSecurity = :s",
      ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(lastSecurity) OR lastSecurity.version <= :v)",
      ExpressionAttributeValues: { ":s": { version, blocked: report.blocked, counts: report.counts, scannedAt: report.scannedAt, stage: extra.stage }, ":v": version },
    }),
  ).catch((e) => {
    if ((e as { name?: string }).name !== "ConditionalCheckFailedException") throw e;
  });
}

export async function getSecurityReport(projectId: string, version: number): Promise<StoredReport | null> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `PROJECT#${projectId}`, SK: sk(version) } }));
  if (!r.Item) return null;
  const { PK: _pk, SK: _sk, ttl: _t, sub: _s, type: _ty, ...report } = r.Item;
  return report as StoredReport;
}

export async function listSecurityReports(projectId: string, limit = 20): Promise<Pick<StoredReport, "projectVersion" | "scannedAt" | "blocked" | "counts" | "stage" | "summary">[]> {
  const r = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      KeyConditionExpression: "PK = :p AND begins_with(SK, :s)",
      ExpressionAttributeValues: { ":p": `PROJECT#${projectId}`, ":s": "SECREPORT#" },
      ProjectionExpression: "projectVersion, scannedAt, blocked, counts, stage, summary",
      ScanIndexForward: false,
      Limit: limit,
    }),
  );
  return (r.Items ?? []) as never;
}
