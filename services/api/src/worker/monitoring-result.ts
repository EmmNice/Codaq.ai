/**
 * The end of a Monitoring Agent task: record the outcome on the incident, publish the fix when
 * the owner allowed it and every check passed, and email the owner.
 */
import type { IncidentStatus } from "@codaq/core";
import { emailIncident, getIncident, updateIncident } from "../lib/monitoring.js";
import { publishProject } from "../lib/publish-project.js";
import type { MonitoringJob } from "./generate.js";

export interface MonitoringOutcome {
  ownerSub: string;
  projectId: string;
  projectName: string;
  ownerEmail?: string;
  monitoring: MonitoringJob;
  /** Version the fix was saved as (undefined when nothing was saved). */
  version?: number;
  heldDraftId?: string;
  checksPassed: boolean;
  changedFiles: number;
  stopped?: string;
  summary: string;
  checks: string[];
  chargedMicro: number;
}

/** No saved fix without passing checks, and nothing published that the checks didn't pass. */
export function incidentStatus(o: Pick<MonitoringOutcome, "version" | "heldDraftId" | "checksPassed" | "changedFiles" | "stopped">): Exclude<IncidentStatus, "published" | "investigating" | "skipped"> {
  if (o.heldDraftId) return "held";
  if (o.stopped && o.version === undefined) return "failed";
  if (o.changedFiles === 0) return "no_change";
  if (o.version !== undefined && o.checksPassed) return "fixed";
  return "held";
}

export async function finishMonitoring(o: MonitoringOutcome): Promise<void> {
  let status: IncidentStatus = incidentStatus(o);
  let publishedVersion: number | undefined;
  let liveUrl: string | undefined;
  let summary = o.summary;
  if (status === "fixed" && o.monitoring.autoPublish) {
    try {
      const p = await publishProject(o.ownerSub, o.projectId, o.ownerSub, "monitoring");
      status = "published";
      publishedVersion = p.version;
      liveUrl = p.url;
    } catch (e) {
      // The publish checks (render, security gate) refused it: the fix stays saved, not live.
      summary = `${summary}\n\nAuto-publish didn't go ahead: ${(e as Error).message}`.trim();
      console.warn(JSON.stringify({ event: "MONITORING_PUBLISH_REFUSED", projectId: o.projectId, incidentId: o.monitoring.incidentId, error: (e as Error).message.slice(0, 300) }));
    }
  }
  const incident = await updateIncident(o.projectId, o.monitoring.incidentId, {
    status,
    summary: summary.slice(0, 1500),
    checks: o.checks.slice(0, 8),
    chargedMicro: o.chargedMicro,
    ...(publishedVersion !== undefined ? { publishedVersion } : {}),
    ...(o.heldDraftId ? { draftId: o.heldDraftId } : {}),
  });
  console.log(JSON.stringify({ event: "MONITORING_RESULT", projectId: o.projectId, incidentId: o.monitoring.incidentId, status, chargedMicro: o.chargedMicro, version: o.version ?? null, publishedVersion: publishedVersion ?? null }));
  if (incident && o.ownerEmail) await emailIncident({ to: o.ownerEmail, incident, projectName: o.projectName, ...(liveUrl ? { liveUrl } : {}) });
}

/** A task that ended without reporting (refused before it started, crashed): the incident says so. */
export async function closeUnfinishedIncident(projectId: string, incidentId: string): Promise<void> {
  const i = await getIncident(projectId, incidentId).catch(() => null);
  if (i?.status === "investigating") await updateIncident(projectId, incidentId, { status: "failed", summary: "The fix didn't finish. Your live app is unchanged." });
}
