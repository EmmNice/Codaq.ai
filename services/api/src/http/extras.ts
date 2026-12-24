/**
 * Media and published-app extras (infra/lib/constructs/media-stack.ts):
 *   POST /attachments                       { name, contentType, size } → presigned upload
 *   GET  /projects/{projectId}/analytics    visitors and errors of the published app
 *   GET  /projects/{projectId}/domain       the custom domain and what's left to do
 *   POST /projects/{projectId}/domain       { action: "connect", domain } | { action: "remove" }
 *   POST /a/{projectId}                     visitor beacon from the published app (public)
 */
import { isPaidPlan } from "@codaq/core";
import { z } from "zod";
import { createUpload } from "../lib/attachments.js";
import { appAnalytics, recordBeacon } from "../lib/app-analytics.js";
import { audit } from "../lib/audit.js";
import { connectDomain, domainsConfigured, getDomain, removeDomain } from "../lib/domains.js";
import { clientIp, handler, HttpError, json, liveCaller, parseBody, type AuthedEvent } from "../lib/http.js";
import { getProfile } from "../lib/ledger.js";
import { projectAccess, projectWith } from "../lib/workspaces.js";
import { hit, HOUR } from "../lib/rate.js";
import { capability } from "../lib/env.js";
import { dayUsage, listIncidents, settingsOf } from "../lib/monitoring.js";
import { platformConfig } from "../lib/platform-config.js";

/** The Monitoring Agent panel: the owner's settings, today's usage, recent incidents and the price. */
async function monitoringView(ownerSub: string, projectId: string, project: unknown) {
  const [config, profile, incidents, today] = await Promise.all([platformConfig(), getProfile(ownerSub), listIncidents(projectId, 10), dayUsage(projectId)]);
  return {
    available: config.monitoringAgent.enabled,
    planOk: isPaidPlan(profile?.plan ?? "FREE"),
    priceMultiplier: config.monitoringAgent.priceMultiplier,
    settings: settingsOf(project as { monitoring?: never }, config.monitoringAgent),
    today,
    incidents,
  };
}

const Upload = z.object({ name: z.string().min(1).max(200), contentType: z.string().min(3).max(100), size: z.number().int().positive() });
const DomainAction = z.discriminatedUnion("action", [z.object({ action: z.literal("connect"), domain: z.string().min(3).max(253) }), z.object({ action: z.literal("remove") })]);

export const main = handler(async (event: AuthedEvent) => {
  // Public beacon first: no caller, never an error response (the page doesn't read it).
  if (event.routeKey === "POST /a/{projectId}") {
    try {
      const raw = event.isBase64Encoded ? Buffer.from(event.body ?? "", "base64").toString() : (event.body ?? "");
      if (raw.length < 2000) await recordBeacon(event.pathParameters?.projectId ?? "", clientIp(event), JSON.parse(raw || "{}"));
    } catch {
      /* malformed beacons are dropped */
    }
    return { statusCode: 204, headers: { "access-control-allow-origin": "*" }, body: "" };
  }

  const me = await liveCaller(event);
  const projectId = event.pathParameters?.projectId ?? "";
  switch (event.routeKey) {
    case "POST /attachments":
      return json(200, await createUpload(me.sub, parseBody(event, Upload)));

    case "GET /projects/{projectId}/analytics": {
      const access = await projectAccess(me.sub, projectId);
      const p = access.project as { publishedUrl?: string };
      return json(200, { published: Boolean(p.publishedUrl), ...(await appAnalytics(projectId)), ...(capability("monitoringAgent") ? { monitoring: await monitoringView(access.ownerSub, projectId, access.project) } : {}) });
    }

    case "GET /projects/{projectId}/domain": {
      // The domain follows the owner's plan, whoever is looking.
      const { ownerSub } = await projectAccess(me.sub, projectId);
      const profile = await getProfile(ownerSub);
      return json(200, { available: domainsConfigured(), planOk: isPaidPlan(profile?.plan ?? "FREE"), domain: await getDomain(projectId) });
    }

    case "POST /projects/{projectId}/domain": {
      // The owner or a workspace admin; the domain belongs to the project owner's account.
      const { project, ownerSub: owner } = await projectWith(me.sub, projectId, "publish");
      const body = parseBody(event, DomainAction);
      if ((await hit("DOMAIN", me.sub, HOUR)) > 10) throw new HttpError(429, "RATE_LIMITED", "Too many domain changes. Try again later.");
      if (body.action === "remove") {
        await removeDomain(projectId);
        await audit({ actor: me.sub, action: "DOMAIN_REMOVE", target: projectId });
        return json(200, { domain: await getDomain(projectId) });
      }
      const profile = await getProfile(owner);
      if (!isPaidPlan(profile?.plan ?? "FREE")) throw new HttpError(403, "PLAN_REQUIRED", "Custom domains are included in paid plans. Upgrade to connect your domain.");
      const state = await connectDomain(owner, projectId, (project as { publishedSlug?: string }).publishedSlug, body.domain);
      await audit({ actor: me.sub, action: "DOMAIN_CONNECT", target: projectId, details: { domain: state.domain } });
      return json(200, { domain: state });
    }
  }
  throw new HttpError(404, "NOT_FOUND");
});
