/**
 * Weekly rescan of published apps (Layer 2): new vulnerabilities are disclosed after an app ships.
 * Each published version is scanned again (dependencies via OSV and Amazon Inspector, plus the
 * code checks); the owner is told when a published app newly has Critical/High findings.
 */
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { securityGate } from "../security/gate.js";
import { ddb } from "../lib/db.js";
import { env } from "../lib/env.js";
import { addStats } from "../lib/ledger.js";
import { notify } from "../lib/notifications.js";
import { getVersionFiles } from "../lib/projects.js";
import { getSecurityReport, saveSecurityReport } from "../lib/security-reports.js";

const MAX_PER_RUN = 200;

export const main = async () => {
  const published = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :p", ExpressionAttributeValues: { ":p": "PUBLISHED" }, Limit: MAX_PER_RUN }));
  let scanned = 0;
  let newlyBlocked = 0;
  for (const item of published.Items ?? []) {
    const sub = String(item.sub);
    const projectId = String(item.projectId ?? item.SK);
    const version = Number(item.version ?? 0);
    try {
      const files = await getVersionFiles(sub, projectId, version);
      const before = await getSecurityReport(projectId, version);
      const report = await securityGate(files, "schedule");
      await saveSecurityReport(sub, projectId, version, report, { stage: "schedule" });
      scanned++;
      if (report.blocked && !before?.blocked) {
        newlyBlocked++;
        await notify(sub, {
          kind: "system",
          title: `Security alert: ${String(item.projectName ?? "your app")}`,
          body: `${report.summary} Open the project and ask Codaq to fix them (security fixes are free).`,
          url: `/workspace?p=${projectId}`,
        });
      }
    } catch (e) {
      console.warn("rescan failed", projectId, (e as Error).message);
    }
  }
  await addStats({ security_rescans: scanned, security_rescan_new_blocked: newlyBlocked });
  console.log(JSON.stringify({ event: "SECURITY_RESCAN", scanned, newlyBlocked }));
  return { scanned, newlyBlocked };
};
