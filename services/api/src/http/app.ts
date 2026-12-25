import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { setMonitored, settingsOf } from "../lib/monitoring.js";
import { customerSecurity, INVITABLE_ROLES } from "@codaq/core";
import { activeRestriction, normalizeMonitoringSettings, EMAIL_TOPIC_IDS, notificationPrefs, buildAppConfig, MODE_ORDER, MODELS, MODES, modeModelFor, minPlanForMode, modesForPlan, isPaidPlan, keys, USERNAME_PATTERN, USERNAME_RULE, purchasablePlanForModel, purchasedCreditKept, limitsFor, minPlanForModel, modelReachable, planAllowsModel, SELECTABLE_MODELS, toUsd } from "@codaq/core";
import { z } from "zod";
import { referralDashboard } from "../lib/referrals.js";
import { setSpendingCap, spendingStatus } from "../lib/spending-caps.js";
import { listDiagnostics } from "./diagnose.js";
import { startVoice, transcribeVoice } from "../lib/voice.js";

const VoiceBody = z.object({ audio: z.string().min(100).max(6_000_000), contentType: z.string().min(5).max(80), language: z.string().max(10).optional() });

const SpendingBody = z.object({ capUsd: z.number().positive().max(100_000).nullable(), warnAtPct: z.array(z.number().int().min(1).max(100)).max(10).optional(), maxConcurrent: z.number().int().min(1).max(50).nullable().optional() });
import { getSecurityReport, listSecurityReports } from "../lib/security-reports.js";
import { launchStatus } from "../agent/deployment-status.js";
import { launchHeadline } from "@codaq/core";
import { recordActivity } from "../lib/activity.js";
import { audit } from "../lib/audit.js";
import { listNotifications, markRead } from "../lib/notifications.js";
import { exportStatus, startExport } from "../lib/exports.js";
import { ddb, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { caller, handler, liveCaller, HttpError, json, parseBody, type AuthedEvent } from "../lib/http.js";
import { getProfile } from "../lib/ledger.js";
import {
  createProject,
  getFiles,
  getProject,
  getVersionFiles,
  LIMITS,
  listProjects,
  saveVersion,
  VersionConflictError,
  validateFiles,
} from "../lib/projects.js";
import { DAY, hit, HOUR, MINUTE } from "../lib/rate.js";
import { appeal, getRestriction } from "../lib/security.js";
import { platformConfig } from "../lib/platform-config.js";
import { approvedModels } from "../lib/model-access.js";
import { deleteProject, requestAccountDeletion } from "../lib/deletion.js";
import {
  acceptInvite,
  createWorkspace,
  deleteWorkspace,
  inviteMember,
  listMembers,
  listWorkspaces,
  moveProject,
  ownedWorkspace,
  PERSONAL,
  previewInvite,
  projectAccess,
  projectWith,
  removeMember,
  renameWorkspace,
  revokeInvite,
  setMemberRole,
  sharedProjects,
} from "../lib/workspaces.js";
import { emailLinks, sendEmail } from "../lib/email.js";
import { ensureCustomerId } from "../lib/customer-id.js";
import { workspaceInvite } from "@codaq/core";
import { activeTask } from "../lib/live.js";
import { maskChatSecrets } from "@codaq/core";
import { capability, CLIENT_CAPABILITIES } from "../lib/env.js";
import { getAppDatabase, MAX_DATABASES } from "../lib/app-db.js";
import { applyDraft, s3Drafts } from "../lib/drafts.js";

const CreateProject = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).optional(),
  /** Create the project in one of the caller's own workspaces. */
  workspaceId: z.string().min(1).max(40).optional(),
});
/** A customer's appeal against a temporary security restriction. */
const Appeal = z.object({ message: z.string().trim().min(10).max(2000) });

const UpdateMe = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    firstName: z.string().trim().min(1).max(40).optional(),
    lastName: z.string().trim().max(40).optional(),
    username: z.string().trim().toLowerCase().optional(),
    /** Email notification switches (sound and browser notifications are per device). */
    notificationPrefs: z
      .object({
        productEmails: z.boolean().optional(),
        agentRunEmail: z.boolean().optional(),
        recapEmail: z.boolean().optional(),
        promoEmails: z.boolean().optional(),
        topics: z.object(Object.fromEntries(EMAIL_TOPIC_IDS.map((t) => [t, z.boolean().optional()]))).strict().optional(),
      })
      .optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), "Nothing to update.");
const ProjectSettings = z.object({
  hideBadge: z.boolean().optional(),
  workspaceId: z.string().min(1).max(40).optional(),
  /** Project rules ("steering"): what Codaq should always follow in this project. */
  rules: z.string().max(4000).optional(),
  /** Monitoring Agent (paid plans): watch the published app's errors and fix them. */
  monitoring: z
    .object({ enabled: z.boolean(), autoPublish: z.boolean().optional(), dailyBudgetUsd: z.number().min(1).max(100).optional(), maxFixesPerDay: z.number().int().min(1).max(20).optional() })
    .optional(),
});
const USERNAME = new RegExp(USERNAME_PATTERN);
const Onboarding = z.object({
  /** Which screen the person reached; saved after every step so they can resume. */
  step: z.enum(["welcome", "profile", "heard", "role", "plan", "done"]),
  firstName: z.string().trim().min(1).max(40).optional(),
  lastName: z.string().trim().max(40).optional(),
  username: z.string().trim().toLowerCase().regex(USERNAME, USERNAME_RULE).optional(),
  heardFrom: z.string().trim().max(40).optional(),
  role: z.string().trim().max(40).optional(),
});
const WorkspaceBody = z.object({ name: z.string().trim().min(1).max(60) });
// PUT /workspaces/{id}: rename, or change one member's role (same route, so no new API resources).
const WorkspaceUpdate = z.union([WorkspaceBody.strict(), z.object({ member: z.string().min(1).max(128), role: z.enum(INVITABLE_ROLES as [string, ...string[]]) }).strict()]);
const InviteBody = z.object({ email: z.email().max(254), role: z.enum(INVITABLE_ROLES as [string, ...string[]]).optional() });
const TokenBody = z.object({ token: z.string().min(20).max(100) });
const DeleteMe = z.object({
  /** The account email, typed by the user to confirm. */
  confirmEmail: z.string().trim().min(3).max(254),
  /** The customer chose to cancel their plan's renewal as well. Closing alone doesn't cancel it. */
  cancelRenewal: z.boolean().default(false),
});
const SaveFiles = z.object({
  files: z.record(z.string(), z.string()),
  /** The project version the editor's files are based on. When set, a newer save is never overwritten. */
  baseVersion: z.number().int().min(0).optional(),
});

/** Claims a username for `sub` (they're unique) and releases the one it had. */
async function claimUsername(sub: string, next: string, current: string | undefined) {
  if (next === current) return;
  if (!USERNAME.test(next)) throw new HttpError(400, "INVALID_USERNAME", USERNAME_RULE);
  try {
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { PK: `USERNAME#${next}`, SK: "OWNER", sub, createdAt: nowIso() }, ConditionExpression: "attribute_not_exists(PK) OR #s = :me", ExpressionAttributeNames: { "#s": "sub" }, ExpressionAttributeValues: { ":me": sub } }));
  } catch (e) {
    if ((e as { name?: string }).name === "ConditionalCheckFailedException") throw new HttpError(409, "USERNAME_TAKEN", "That username is taken.");
    throw e;
  }
  if (current) await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `USERNAME#${current}`, SK: "OWNER" }, ConditionExpression: "#s = :me", ExpressionAttributeNames: { "#s": "sub" }, ExpressionAttributeValues: { ":me": sub } })).catch(() => undefined);
}

/** Authenticated user API: profile, balance, projects and files. */
export const main = handler(async (event: AuthedEvent) => {
  // Public: plans, limits, providers and switches for clients that update slowly (mobile).
  // Nothing account-specific; cached for 5 minutes by clients and any CDN in front.
  if (event.routeKey === "GET /app-config") {
    const [c, approved] = await Promise.all([platformConfig(), approvedModels().catch(() => [] as string[])]);
    const models = { planModels: c.planModels, disabledModels: c.disabledModels, approved };
    return json(200, buildAppConfig({ features: c.features, maintenanceMessage: c.maintenanceMessage, supportEmail: env.supportEmail, planPrices: c.planPrices, models }), { "cache-control": "public, max-age=300" });
  }
  const me = await liveCaller(event, { allowClosed: event.routeKey === "GET /me" });
  // General API rate limit: 120 requests/minute per user.
  if ((await hit("API", me.sub, MINUTE)) > 120) throw new HttpError(429, "RATE_LIMITED");

  const route = event.routeKey;
  const id = event.pathParameters?.projectId;

  switch (route) {
    case "GET /me": {
      const [p, { disabledModels, planModels: pm }, approved] = await Promise.all([getProfile(me.sub), platformConfig(), approvedModels().catch(() => [] as string[])]);
      if (!p) throw new HttpError(404, "PROFILE_NOT_FOUND", "Your account is still being set up. Refresh in a moment.");
      // Accounts from before customer IDs existed get theirs on first load.
      const customerId = await ensureCustomerId(p.sub, p.customerId).catch(() => p.customerId ?? null);
      return json(200, {
        sub: p.sub,
        customerId,
        email: p.email,
        name: p.name,
        plan: p.plan,
        status: p.status,
        balanceMicro: p.balanceMicro,
        periodCreditsMicro: p.periodCreditsMicro,
        purchasedMicro: purchasedCreditKept(p.purchasedMicro, p.balanceMicro, p.heldPurchasedMicro),
        currentPeriodEnd: p.currentPeriodEnd,
        promptCount: p.promptCount,
        // Tasks reserved and not yet settled. Clients that lost the live stream (mobile after
        // backgrounding) poll this to tell "still working" from "finished without a result".
        activeGenerations: (p as { activeGenerations?: number }).activeGenerations ?? 0,
        createdAt: p.createdAt,
        purgeAfter: (p as { purgeAfter?: string }).purgeAfter,
        // Models AWS hasn't enabled yet are left out entirely until the access check confirms them.
        models: SELECTABLE_MODELS.filter((m) => !disabledModels.includes(m.id) && modelReachable(m.id, approved) && minPlanForModel(m.id, pm ?? undefined))
          .map((m) => ({ id: m.id, label: m.label, provider: m.provider, description: m.description, tier: m.tier, available: planAllowsModel(p.plan, m.id, pm ?? undefined), minPlan: purchasablePlanForModel(m.id, pm ?? undefined) })),
        // Codaq modes (manual choices next to Auto). The plan decides which are usable; the router enforces it.
        // Codaq modes (manual choices next to Auto). The plan decides which are usable; the router
        // enforces it. `models`: what the mode builds with on the plan that unlocks it (upgrade dialog).
        modes: MODE_ORDER.map((m) => {
          const plan = modesForPlan(p.plan).includes(m) ? p.plan : minPlanForMode(m);
          // Every model this plan can use in this mode (and the plan's other modes), strongest first,
          // so the upgrade dialog lists everything that unlocks, not only the first model in a list.
          const ids = new Set<string>();
          for (const mm of [...modesForPlan(plan)].reverse())
            for (const id of [...MODES[mm].models.agent.heavy, ...MODES[mm].models.agent.standard, ...MODES[mm].models.agent.light, ...MODES[mm].models.chat])
              if (planAllowsModel(plan, id, pm ?? undefined) && modelReachable(id, approved) && !planAllowsModel(p.plan, id, pm ?? undefined)) ids.add(id);
          for (const c of ["light", "standard", "heavy"] as const) {
            const id = modeModelFor(m, plan, "agent", c, approved, pm ?? undefined);
            if (id && !planAllowsModel(p.plan, id, pm ?? undefined)) ids.add(id);
          }
          // …then every other model that plan adds (e.g. a model AWS just enabled), so it shows up
          // when the customer taps the plan without waiting for a mode list to name it.
          for (const x of SELECTABLE_MODELS)
            if (!disabledModels.includes(x.id) && modelReachable(x.id, approved) && planAllowsModel(plan, x.id, pm ?? undefined) && !planAllowsModel(p.plan, x.id, pm ?? undefined)) ids.add(x.id);
          return { id: MODES[m].id, label: MODES[m].label, description: MODES[m].description, models: [...ids].map((id) => MODELS[id as keyof typeof MODELS].label), available: modesForPlan(p.plan).includes(m), minPlan: minPlanForMode(m) };
        }),
        notificationPrefs: notificationPrefs((p as { notificationPrefs?: object }).notificationPrefs as never),
        limits: limitsFor(p.plan),
        onboardedAt: (p as { onboardedAt?: string }).onboardedAt,
        onboardingStep: (p as { onboardingStep?: string }).onboardingStep,
        heardFrom: (p as { heardFrom?: string }).heardFrom,
        role: (p as { role?: string }).role,
        firstName: (p as { firstName?: string }).firstName,
        lastName: (p as { lastName?: string }).lastName,
        username: (p as { username?: string }).username,
        // A temporary security restriction (null when none): clients explain it and offer an appeal.
        restriction: activeRestriction(p) ? await getRestriction(p.sub).then((r) => r && { level: r.level, until: r.until, appealed: Boolean(r.appeal) }).catch(() => null) : null,
        // Stage capabilities the client shows UI for (off unless enabled in infra/config/stages.ts).
        capabilities: Object.fromEntries(CLIENT_CAPABILITIES.map((c) => [c, capability(c)])),
      });
    }
    case "POST /me/appeal": {
      const { message } = parseBody(event, Appeal);
      if ((await hit("APPEAL", me.sub, DAY)) > 3) throw new HttpError(429, "RATE_LIMITED", "You've already sent an appeal today. Our team will reply by email.");
      await appeal(me.sub, message);
      return json(200, { ok: true, message: "Thanks. Our team will review this and reply by email, usually within one business day." });
    }
    case "PUT /me": {
      // Name and username. The email is the sign-in identity and can't be changed here.
      const body = parseBody(event, UpdateMe);
      const p = (await getProfile(me.sub)) as (Awaited<ReturnType<typeof getProfile>> & { firstName?: string; lastName?: string; username?: string }) | null;
      if (!p) throw new HttpError(404, "PROFILE_NOT_FOUND");
      if (body.username !== undefined) await claimUsername(me.sub, body.username, p.username);
      const set: Record<string, unknown> = { updatedAt: nowIso() };
      if (body.firstName !== undefined) set.firstName = body.firstName;
      if (body.lastName !== undefined) set.lastName = body.lastName;
      if (body.username !== undefined) set.username = body.username;
      if (body.notificationPrefs) {
        const before = notificationPrefs((p as { notificationPrefs?: object }).notificationPrefs as never);
        set.notificationPrefs = notificationPrefs({ ...before, ...body.notificationPrefs, topics: { ...before.topics, ...(body.notificationPrefs.topics ?? {}) } } as never);
      }
      // The display name follows first + last name unless one is given directly.
      if (body.name !== undefined) set.name = body.name;
      else if (body.firstName !== undefined || body.lastName !== undefined) set.name = [body.firstName ?? p.firstName, body.lastName ?? p.lastName].filter(Boolean).join(" ").trim() || p.name;
      const ks = Object.keys(set);
      await ddb.send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: keys.user(me.sub),
          UpdateExpression: `SET ${ks.map((_, i) => `#k${i} = :v${i}`).join(", ")}`,
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeNames: Object.fromEntries(ks.map((k, i) => [`#k${i}`, k])),
          ExpressionAttributeValues: Object.fromEntries(ks.map((k, i) => [`:v${i}`, set[k]])),
        }),
      );
      return json(200, {
        name: set.name ?? p.name,
        firstName: set.firstName ?? p.firstName,
        lastName: set.lastName ?? p.lastName,
        username: set.username ?? p.username,
        notificationPrefs: notificationPrefs((set.notificationPrefs ?? (p as { notificationPrefs?: object }).notificationPrefs) as never),
      });
    }

    // ── Notification center ──
    case "GET /notifications":
      return json(200, await listNotifications(me.sub));
    case "POST /notifications/read": {
      const { ids } = parseBody(event, z.object({ ids: z.array(z.string().max(40)).max(100).optional() }));
      return json(200, { marked: await markRead(me.sub, ids) });
    }

    // ── Bulk export of the user's apps ──
    case "POST /me/exports": {
      if ((await hit("EXPORT", me.sub, HOUR)) > 3) throw new HttpError(429, "RATE_LIMITED", "You can start 3 exports an hour. Try again later.");
      const job = await startExport(me.sub);
      return json(202, job);
    }
    case "GET /me/exports/{exportId}": {
      return json(200, await exportStatus(me.sub, event.pathParameters!.exportId!));
    }
    case "DELETE /me": {
      const { confirmEmail, cancelRenewal } = parseBody(event, DeleteMe);
      const p = await getProfile(me.sub);
      if (!p) throw new HttpError(404, "PROFILE_NOT_FOUND");
      if (confirmEmail.toLowerCase() !== p.email.toLowerCase()) throw new HttpError(400, "CONFIRMATION_MISMATCH", "Type your account email exactly to confirm.");
      if (p.status === "BANNED" || p.status === "SUSPENDED") throw new HttpError(403, "ACCOUNT_BLOCKED", "Contact support to close this account.");
      // Closed now, kept 14 days so support can restore it, then permanently deleted.
      return json(200, await requestAccountDeletion(me.sub, me.sub, { cancelRenewal }));
    }
    case "PUT /projects/{projectId}/settings": {
      // Owner or admin; moving between workspaces is the owner's alone (the workspaces are theirs).
      const a = await projectWith(me.sub, id!, "settings");
      const project = a.project;
      const owner = a.ownerSub;
      const body = parseBody(event, ProjectSettings);
      if (body.workspaceId) {
        if (a.role !== "owner") throw new HttpError(403, "ROLE_FORBIDDEN", "Only the owner can move a project to another workspace.");
        await moveProject(me.sub, project.projectId, body.workspaceId);
      }
      if (body.monitoring) {
        if (!capability("monitoringAgent")) throw new HttpError(404, "NOT_AVAILABLE", "The Monitoring Agent isn't available yet.");
        const config = await platformConfig();
        const p = await getProfile(owner);
        if (body.monitoring.enabled && !isPaidPlan(p?.plan ?? "FREE")) throw new HttpError(403, "PLAN_REQUIRED", "The Monitoring Agent is available on paid plans.", { requiredPlan: "PRO" });
        if (body.monitoring.enabled && !config.monitoringAgent.enabled) throw new HttpError(403, "FEATURE_DISABLED", config.maintenanceMessage);
        const current = settingsOf(project as { monitoring?: never }, config.monitoringAgent);
        const next = normalizeMonitoringSettings({ ...current, ...body.monitoring }, config.monitoringAgent);
        await ddb.send(
          new UpdateCommand({
            TableName: env.tableName,
            Key: keys.project(owner, project.projectId),
            UpdateExpression: "SET monitoring = :m, updatedAt = :now",
            ExpressionAttributeValues: { ":m": next, ":now": nowIso() },
          }),
        );
        await setMonitored(owner, project.projectId, next);
        await audit({ actor: me.sub, action: "MONITORING_SETTINGS", target: project.projectId, details: { ...next, ...(owner !== me.sub ? { owner } : {}) } });
        return json(200, { monitoring: next });
      }
      if (body.rules !== undefined) {
        const rules = maskChatSecrets(body.rules).text.trim();
        await ddb.send(
          new UpdateCommand({
            TableName: env.tableName,
            Key: keys.project(owner, project.projectId),
            UpdateExpression: rules ? "SET #r = :r, updatedAt = :now" : "REMOVE #r SET updatedAt = :now",
            ExpressionAttributeNames: { "#r": "rules" },
            ExpressionAttributeValues: { ...(rules ? { ":r": rules } : {}), ":now": nowIso() },
          }),
        );
        if (body.hideBadge === undefined) return json(200, { rules });
      }
      if (body.hideBadge === undefined) return json(200, { workspaceId: body.workspaceId });
      if (body.hideBadge === true) {
        const p = await getProfile(owner);
        if (!limitsFor(p?.plan).removeBadge) throw new HttpError(403, "PLAN_REQUIRED", "Removing the \"Made with Codaq\" badge needs a paid plan.", { requiredPlan: "PRO" });
      }
      await ddb.send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: keys.project(owner, project.projectId),
          UpdateExpression: "SET hideBadge = :h, updatedAt = :now",
          ExpressionAttributeValues: { ":h": Boolean(body.hideBadge), ":now": nowIso() },
        }),
      );
      return json(200, { hideBadge: Boolean(body.hideBadge), republishNeeded: Boolean((project as { publishedUrl?: string }).publishedUrl) });
    }
    case "DELETE /projects/{projectId}": {
      await getProject(me.sub, id!);
      return json(200, { ok: true, ...(await deleteProject(me.sub, id!)) });
    }
    case "GET /me/username": {
      const u = String(event.queryStringParameters?.u ?? "").trim().toLowerCase();
      if (!USERNAME.test(u)) return json(200, { available: false, reason: "Use 3-30 letters, numbers, - or _." });
      const taken = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `USERNAME#${u}`, SK: "OWNER" } }))).Item;
      return json(200, { available: !taken || taken.sub === me.sub });
    }
    case "PUT /me/onboarding": {
      const body = parseBody(event, Onboarding);
      const p = await getProfile(me.sub);
      if (!p) throw new HttpError(404, "PROFILE_NOT_FOUND");
      if (body.username) await claimUsername(me.sub, body.username, (p as { username?: string }).username);
      const set: Record<string, unknown> = { onboardingStep: body.step, updatedAt: nowIso() };
      for (const k of ["firstName", "lastName", "username", "heardFrom", "role"] as const) if (body[k] !== undefined) set[k] = body[k];
      if (body.firstName !== undefined) set.name = [body.firstName, body.lastName ?? (p as { lastName?: string }).lastName].filter(Boolean).join(" ").trim();
      if (body.step === "done") set.onboardedAt = nowIso();
      const names = Object.fromEntries(Object.keys(set).map((k, i) => [`#k${i}`, k]));
      const values = Object.fromEntries(Object.keys(set).map((k, i) => [`:v${i}`, set[k]]));
      await ddb.send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: keys.user(me.sub),
          UpdateExpression: `SET ${Object.keys(set).map((_, i) => `#k${i} = :v${i}`).join(", ")}`,
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        }),
      );
      return json(200, { ok: true, step: body.step });
    }
    case "GET /projects/{projectId}/diagnostics":
      return json(200, await listDiagnostics(me, event.pathParameters?.projectId ?? ""));

    case "POST /voice": {
      const b = parseBody(event, VoiceBody);
      return json(200, await startVoice(me.sub, b));
    }
    case "POST /voice/{id}":
      return json(200, await transcribeVoice(me.sub, event.pathParameters?.id ?? "", 20_000));

    case "GET /me/spending":
      return json(200, await spendingStatus(me.sub));
    case "PUT /me/spending": {
      const b = parseBody(event, SpendingBody);
      return json(200, await setSpendingCap(me.sub, b));
    }

    case "GET /me/referrals":
      return json(200, await referralDashboard(me.sub));

    case "GET /me/ledger": {
      const res = await ddb.send(
        new QueryCommand({
          TableName: env.tableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :l)",
          ExpressionAttributeValues: { ":pk": `USER#${me.sub}`, ":l": "LEDGER#" },
          ScanIndexForward: false,
          Limit: 50,
        }),
      );
      return json(200, {
        entries: (res.Items ?? []).map((e) => ({
          kind: e.kind,
          amountUsd: toUsd(Number(e.amountMicro)),
          modelId: e.modelId,
          inputTokens: e.inputTokens,
          outputTokens: e.outputTokens,
          createdAt: e.createdAt,
        })),
      });
    }
    case "GET /projects": {
      // The caller's own projects plus projects shared with them through a workspace.
      const [own, shared] = await Promise.all([listProjects(me.sub), sharedProjects(me.sub)]);
      return json(200, { projects: [...own.map((p) => ({ ...p, role: "owner" })), ...shared].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) });
    }
    case "GET /workspaces":
      return json(200, { workspaces: (await listWorkspaces(me.sub)).map(({ ownerSub: _o, ...w }) => w) });
    case "POST /workspaces": {
      const { name } = parseBody(event, WorkspaceBody);
      return json(201, { workspace: await createWorkspace(me.sub, name) });
    }
    case "PUT /workspaces/{workspaceId}": {
      const body = parseBody(event, WorkspaceUpdate);
      const wid = event.pathParameters!.workspaceId!;
      if ("member" in body) {
        const r = await setMemberRole(me.sub, wid, body.member, body.role as (typeof INVITABLE_ROLES)[number]);
        await audit({ actor: me.sub, action: "WORKSPACE_ROLE_CHANGE", target: wid, details: { member: body.member, role: body.role } });
        return json(200, { ok: true, ...r });
      }
      await renameWorkspace(me.sub, wid, body.name);
      return json(200, { ok: true });
    }
    case "DELETE /workspaces/{workspaceId}":
      await deleteWorkspace(me.sub, event.pathParameters!.workspaceId!);
      return json(200, { ok: true });
    case "GET /workspaces/{workspaceId}/members":
      return json(200, await listMembers(me.sub, event.pathParameters!.workspaceId!));
    case "POST /workspaces/{workspaceId}/invites": {
      const { email, role } = parseBody(event, InviteBody);
      if ((await hit("INVITE", me.sub, MINUTE)) > 10) throw new HttpError(429, "RATE_LIMITED");
      const inv = await inviteMember(me.sub, event.pathParameters!.workspaceId!, email, (role ?? "developer") as (typeof INVITABLE_ROLES)[number]);
      const url = `${env.publicSiteUrl}/invite?token=${encodeURIComponent(inv.token)}`;
      const mail = await sendEmail({ to: email.toLowerCase(), category: "support", content: workspaceInvite({ ownerName: inv.inviterName, workspaceName: inv.workspaceName, url, expiresIso: inv.expiresAt, role: inv.role }, emailLinks()), idempotencyKey: `invite-${inv.inviteId}` }).catch(() => ({ sent: false }));
      await audit({ actor: me.sub, action: "WORKSPACE_INVITE", target: event.pathParameters!.workspaceId!, details: { role: inv.role } });
      // The inviter also gets the link to share another way. It only works for an account with the
      // invited email, so it grants nothing to anyone else.
      return json(201, { inviteId: inv.inviteId, role: inv.role, expiresAt: inv.expiresAt, emailed: mail.sent, link: url });
    }
    case "DELETE /workspaces/{workspaceId}/invites/{inviteId}":
      await revokeInvite(me.sub, event.pathParameters!.workspaceId!, event.pathParameters!.inviteId!);
      return json(200, { ok: true });
    case "DELETE /workspaces/{workspaceId}/members/{memberSub}":
      await removeMember(me.sub, event.pathParameters!.workspaceId!, event.pathParameters!.memberSub!);
      return json(200, { ok: true });
    case "POST /invites/preview":
      return json(200, await previewInvite(parseBody(event, TokenBody).token));
    case "POST /invites/accept":
      return json(200, { workspace: await acceptInvite(me.sub, parseBody(event, TokenBody).token) });
    case "POST /projects": {
      const body = parseBody(event, CreateProject);
      const p = await getProfile(me.sub);
      const max = p && isPaidPlan(p.plan) ? LIMITS.maxProjectsPaid : LIMITS.maxProjectsFree;
      if (body.workspaceId && body.workspaceId !== PERSONAL) await ownedWorkspace(me.sub, body.workspaceId);
      const created = await createProject(me.sub, body.name, body.description, max);
      if (body.workspaceId && body.workspaceId !== PERSONAL) await moveProject(me.sub, created.projectId, body.workspaceId);
      await recordActivity({ sub: me.sub, kind: "project_created", projectId: created.projectId, projectName: body.name, workspaceId: body.workspaceId && body.workspaceId !== PERSONAL ? body.workspaceId : undefined });
      return json(201, { project: { ...created, ...(body.workspaceId && body.workspaceId !== PERSONAL ? { workspaceId: body.workspaceId } : {}) } });
    }
    case "GET /projects/{projectId}": {
      const a = await projectAccess(me.sub, id!);
      const [files, active] = await Promise.all([getFiles(a.ownerSub, id!), activeTask(id!).catch(() => null)]);
      // `active`: a task is running on the project now (the editor attaches to it over the socket).
      // Owners get the full record; collaborators only what the editor needs (no internal keys,
      // deploy ids or private repository paths).
      const p = a.project as unknown as Record<string, unknown>;
      const project =
        a.role === "owner"
          ? { ...p, role: a.role }
          : {
              ...Object.fromEntries(["projectId", "name", "description", "version", "fileCount", "createdAt", "updatedAt", "publishedUrl", "publishedAt", "workspaceId", "hideBadge", "rules"].filter((k) => k in p).map((k) => [k, p[k]])),
              ...(p.importedFrom ? { importedFrom: { host: (p.importedFrom as { host?: string }).host, repo: (p.importedFrom as { repo?: string }).repo, url: (p.importedFrom as { url?: string }).url, pullRequestUrl: (p.importedFrom as { pullRequestUrl?: string }).pullRequestUrl, pullRequestNumber: (p.importedFrom as { pullRequestNumber?: number }).pullRequestNumber } } : {}),
              role: a.role,
            };
      return json(200, { project, files, ...(active ? { active } : {}) });
    }
    case "PUT /projects/{projectId}/files": {
      const a = await projectWith(me.sub, id!, "edit");
      const { files, baseVersion } = parseBody(event, SaveFiles);
      try {
        const version = await saveVersion(a.ownerSub, id!, validateFiles(files), { expectedVersion: baseVersion });
        // Editor autosaves: one "edited" event per project per hour.
        await recordActivity({ sub: me.sub, kind: "files_edited", projectId: id!, projectName: a.project.name, workspaceId: (a.project as { workspaceId?: string }).workspaceId, dedupeKey: id! });
        return json(200, { version });
      } catch (e) {
        if (e instanceof VersionConflictError) {
          throw new HttpError(409, "VERSION_CONFLICT", "This project changed somewhere else (another tab or a Codaq task). Reload to get the latest version, then reapply your edit.");
        }
        throw e;
      }
    }
    case "GET /projects/{projectId}/generations": {
      await projectAccess(me.sub, id!);
      const res = await ddb.send(
        new QueryCommand({
          TableName: env.tableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :g)",
          ExpressionAttributeValues: { ":pk": `PROJECT#${id}`, ":g": "GEN#" },
          ScanIndexForward: false,
          Limit: 30,
        }),
      );
      return json(200, {
        generations: (res.Items ?? []).reverse().map((g) => ({
          generationId: g.generationId,
          prompt: g.prompt,
          message: g.message,
          files: g.files,
          created: g.created ?? [],
          plan: g.plan ?? [],
          timeline: g.timeline ?? undefined,
          mode: g.mode ?? "agent",
          model: g.model,
          chargedMicro: g.chargedMicro,
          latencyMs: typeof g.latencyMs === "number" ? g.latencyMs : undefined,
          stopped: g.stopped,
          version: g.version,
          security: customerSecurity(g.security),
          checks: g.checks,
          steps: Array.isArray(g.steps) ? g.steps : undefined,
          intent: g.intent,
          ...(g.phase ? { phase: g.phase } : {}),
          createdAt: g.createdAt,
        })),
      });
    }
    case "GET /projects/{projectId}/security": {
      const a = await projectAccess(me.sub, id!);
      const reports = await listSecurityReports(id!);
      const latest = reports[0] ? await getSecurityReport(id!, reports[0].projectVersion) : null;
      return json(200, { currentVersion: a.project.version, latest: customerSecurity(latest), history: reports.map((h) => customerSecurity(h)) });
    }

    case "GET /projects/{projectId}/launch": {
      // The go-live checklist: what has to be true before the app is ready for real users.
      const a = await projectAccess(me.sub, id!);
      const files = await getFiles(a.ownerSub, id!);
      const c = await launchStatus(id!, a.project, files);
      return json(200, { ready: c.ready, headline: launchHeadline(c), items: c.items, version: a.project.version });
    }

    case "GET /projects/{projectId}/security/{version}": {
      await projectAccess(me.sub, id!);
      const v = Number(event.pathParameters?.version);
      if (!Number.isInteger(v) || v < 0) throw new HttpError(400, "INVALID_VERSION");
      const report = await getSecurityReport(id!, v);
      if (!report) throw new HttpError(404, "NOT_FOUND", "No security report for this version.");
      return json(200, { report: customerSecurity(report) });
    }

    case "GET /projects/{projectId}/changes/{generationId}": {
      // Details → Changes for one task: per-file diffs saved when the task ended.
      await projectAccess(me.sub, id!);
      const gid = event.pathParameters?.generationId ?? "";
      if (!/^[\w-]{4,64}$/.test(gid)) throw new HttpError(404, "NOT_FOUND");
      const it = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `PROJECT#${id}`, SK: `CHANGES#${gid}` } }))).Item;
      return json(200, { changes: (it?.changes as unknown[]) ?? [] });
    }
    case "GET /projects/{projectId}/database": {
      // What the Codaq Cloud → Database tab shows. Never the connection secret.
      const a = await projectAccess(me.sub, id!);
      if (!capability("appDatabases")) return json(200, { available: false, database: null });
      const db = await getAppDatabase(id!);
      const owner = await getProfile(a.ownerSub);
      return json(200, {
        available: true,
        database: db && db.sub === a.ownerSub ? { engine: "Codaq Database (PostgreSQL)", host: db.host, createdAt: db.createdAt } : null,
        included: MAX_DATABASES[owner?.plan ?? "FREE"] ?? 1,
      });
    }
    // ── Drafts (capability safeDrafts): kept work that isn't the current version ──
    case "GET /projects/{projectId}/drafts": {
      if (!capability("safeDrafts") && !capability("livePreview")) return json(200, { drafts: [] });
      await projectAccess(me.sub, id!);
      // Checkpoints of running tasks are the live preview's business, not a list of drafts.
      return json(200, { drafts: (await s3Drafts.list(id!)).filter((d) => d.kind !== "checkpoint") });
    }
    case "GET /projects/{projectId}/drafts/{draftId}": {
      const a = await projectAccess(me.sub, id!);
      const d = await s3Drafts.get(a.ownerSub, id!, String(event.pathParameters?.draftId));
      if (!d) throw new HttpError(404, "DRAFT_NOT_FOUND");
      return json(200, { draft: d });
    }
    case "POST /projects/{projectId}/drafts/{draftId}/apply": {
      const a = await projectWith(me.sub, id!, "edit");
      const draftId = String(event.pathParameters?.draftId);
      const r = await applyDraft(a.ownerSub, id!, draftId, {
        drafts: s3Drafts,
        current: async () => ({ version: (await getProject(a.ownerSub, id!)).version, files: await getFiles(a.ownerSub, id!) }),
        versionFiles: (v) => getVersionFiles(a.ownerSub, id!, v),
        save: (files, expectedVersion) => saveVersion(a.ownerSub, id!, files, { expectedVersion, model: "draft" }),
        validate: validateFiles,
        isConflict: (e) => e instanceof VersionConflictError,
      });
      await audit({ actor: me.sub, action: "DRAFT_APPLY", target: id!, details: { draftId, version: r.version, conflicts: r.conflicts } });
      return json(200, r);
    }
    case "DELETE /projects/{projectId}/drafts/{draftId}": {
      const a = await projectWith(me.sub, id!, "edit");
      await s3Drafts.remove(a.ownerSub, id!, String(event.pathParameters?.draftId));
      return json(200, { ok: true });
    }
    // Build Board "Revert to here" after the task ended: the project becomes the step checkpoint
    // (a new version; nothing is lost, the current version stays in history). Code only.
    case "POST /projects/{projectId}/checkpoints/{draftId}/restore": {
      const a = await projectWith(me.sub, id!, "edit");
      const draftId = String(event.pathParameters?.draftId);
      if (!/^step-[\w-]{4,80}$/.test(draftId)) throw new HttpError(400, "INVALID_CHECKPOINT");
      const cp = await s3Drafts.get(a.ownerSub, id!, draftId);
      if (!cp || cp.kind !== "step" || cp.projectId !== id) throw new HttpError(404, "CHECKPOINT_NOT_FOUND");
      const version = await saveVersion(a.ownerSub, id!, cp.files, { model: "checkpoint" });
      await audit({ actor: me.sub, action: "CHECKPOINT_RESTORE", target: id!, details: { draftId, version } });
      return json(200, { version });
    }
    // Build Board "Reject this change" after the task ended: one file goes back to how it was
    // before that task (the version before the task's own), everything else stays.
    case "POST /projects/{projectId}/revert-file": {
      const a = await projectWith(me.sub, id!, "edit");
      const { path, version: v } = parseBody(event, z.object({ path: z.string().min(1).max(300), version: z.number().int().min(1) }));
      if (v > a.project.version) throw new HttpError(400, "INVALID_VERSION");
      const [before, current] = await Promise.all([getVersionFiles(a.ownerSub, id!, v - 1), getFiles(a.ownerSub, id!)]);
      const next = { ...current };
      if (path in before) next[path] = before[path]!;
      else delete next[path];
      if (next[path] === current[path] && (path in next) === (path in current)) return json(200, { version: a.project.version, unchanged: true });
      const version = await saveVersion(a.ownerSub, id!, next);
      return json(200, { version });
    }
    case "POST /projects/{projectId}/restore/{version}": {
      const a = await projectWith(me.sub, id!, "edit");
      const v = Number(event.pathParameters?.version);
      if (!Number.isInteger(v) || v < 0 || v > a.project.version) throw new HttpError(400, "INVALID_VERSION");
      const version = await saveVersion(a.ownerSub, id!, await getVersionFiles(a.ownerSub, id!, v));
      return json(200, { version });
    }
    default:
      throw new HttpError(404, "NOT_FOUND");
  }
});
