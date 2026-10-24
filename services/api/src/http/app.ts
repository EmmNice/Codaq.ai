import { QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { isPaidPlan, keys, SELECTABLE_MODELS, toUsd } from "@codaq/core";
import { z } from "zod";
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
import { hit, MINUTE } from "../lib/rate.js";
import { platformConfig } from "../lib/platform-config.js";
import { deleteProject, requestAccountDeletion } from "../lib/deletion.js";

const CreateProject = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).optional(),
});
const UpdateMe = z.object({
  name: z.string().trim().min(1).max(80),
});
const DeleteMe = z.object({
  /** The account email, typed by the user to confirm. */
  confirmEmail: z.string().trim().min(3).max(254),
});
const SaveFiles = z.object({
  files: z.record(z.string(), z.string()),
  /** The project version the editor's files are based on. When set, a newer save is never overwritten. */
  baseVersion: z.number().int().min(0).optional(),
});

/** Authenticated user API: profile, balance, projects and files. */
export const main = handler(async (event: AuthedEvent) => {
  const me = await liveCaller(event, { allowClosed: event.routeKey === "GET /me" });
  // General API rate limit: 120 requests/minute per user.
  if ((await hit("API", me.sub, MINUTE)) > 120) throw new HttpError(429, "RATE_LIMITED");

  const route = event.routeKey;
  const id = event.pathParameters?.projectId;

  switch (route) {
    case "GET /me": {
      const [p, { disabledModels }] = await Promise.all([getProfile(me.sub), platformConfig()]);
      if (!p) throw new HttpError(404, "PROFILE_NOT_FOUND", "Your account is still being set up. Refresh in a moment.");
      return json(200, {
        sub: p.sub,
        email: p.email,
        name: p.name,
        plan: p.plan,
        status: p.status,
        balanceMicro: p.balanceMicro,
        periodCreditsMicro: p.periodCreditsMicro,
        currentPeriodEnd: p.currentPeriodEnd,
        promptCount: p.promptCount,
        createdAt: p.createdAt,
        purgeAfter: (p as { purgeAfter?: string }).purgeAfter,
        models: SELECTABLE_MODELS.filter((m) => !disabledModels.includes(m.id)).map((m) => ({ id: m.id, label: m.label, provider: m.provider, description: m.description, tier: m.tier })),
      });
    }
    case "PUT /me": {
      // Display name only. The email is the sign-in identity and can't be changed here.
      const { name } = parseBody(event, UpdateMe);
      await ddb.send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: keys.user(me.sub),
          UpdateExpression: "SET #n = :n, updatedAt = :now",
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeNames: { "#n": "name" },
          ExpressionAttributeValues: { ":n": name, ":now": nowIso() },
        }),
      );
      return json(200, { name });
    }
    case "DELETE /me": {
      const { confirmEmail } = parseBody(event, DeleteMe);
      const p = await getProfile(me.sub);
      if (!p) throw new HttpError(404, "PROFILE_NOT_FOUND");
      if (confirmEmail.toLowerCase() !== p.email.toLowerCase()) throw new HttpError(400, "CONFIRMATION_MISMATCH", "Type your account email exactly to confirm.");
      if (p.status === "BANNED" || p.status === "SUSPENDED") throw new HttpError(403, "ACCOUNT_BLOCKED", "Contact support to close this account.");
      // Closed now, kept 14 days so support can restore it, then permanently deleted.
      return json(200, await requestAccountDeletion(me.sub));
    }
    case "DELETE /projects/{projectId}": {
      await getProject(me.sub, id!);
      return json(200, { ok: true, ...(await deleteProject(me.sub, id!)) });
    }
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
    case "GET /projects":
      return json(200, { projects: await listProjects(me.sub) });
    case "POST /projects": {
      const body = parseBody(event, CreateProject);
      const p = await getProfile(me.sub);
      const max = p && isPaidPlan(p.plan) ? LIMITS.maxProjectsPaid : LIMITS.maxProjectsFree;
      return json(201, { project: await createProject(me.sub, body.name, body.description, max) });
    }
    case "GET /projects/{projectId}": {
      const project = await getProject(me.sub, id!);
      return json(200, { project, files: await getFiles(me.sub, id!) });
    }
    case "PUT /projects/{projectId}/files": {
      await getProject(me.sub, id!);
      const { files, baseVersion } = parseBody(event, SaveFiles);
      try {
        const version = await saveVersion(me.sub, id!, validateFiles(files), { expectedVersion: baseVersion });
        return json(200, { version });
      } catch (e) {
        if (e instanceof VersionConflictError) {
          throw new HttpError(409, "VERSION_CONFLICT", "This project changed somewhere else (another tab or a Codaq task). Reload to get the latest version, then reapply your edit.");
        }
        throw e;
      }
    }
    case "GET /projects/{projectId}/generations": {
      await getProject(me.sub, id!);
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
          mode: g.mode ?? "agent",
          model: g.model,
          chargedMicro: g.chargedMicro,
          stopped: g.stopped,
          version: g.version,
          security: g.security,
          checks: g.checks,
          intent: g.intent,
          createdAt: g.createdAt,
        })),
      });
    }
    case "POST /projects/{projectId}/restore/{version}": {
      const project = await getProject(me.sub, id!);
      const v = Number(event.pathParameters?.version);
      if (!Number.isInteger(v) || v < 0 || v > project.version) throw new HttpError(400, "INVALID_VERSION");
      const version = await saveVersion(me.sub, id!, await getVersionFiles(me.sub, id!, v));
      return json(200, { version });
    }
    default:
      throw new HttpError(404, "NOT_FOUND");
  }
});
