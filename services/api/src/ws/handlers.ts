import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { resolveAttachments, type Attachment } from "../lib/attachments.js";
import type { HttpError } from "../lib/http.js";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { activeRestriction, AUP_BLOCK_MESSAGE, maskChatSecrets, onlySecrets, SECRET_REMOVED_MESSAGE, errorSignature, isModeChoice, promptInjection, screenPrompt, isModelId, parseByokChoice, keys, modelReachable, MODELS, shouldBreakLoop } from "@codaq/core";
import type { APIGatewayProxyResultV2, APIGatewayProxyWebsocketEventV2 } from "aws-lambda";
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { z } from "zod";
import { audit, fraudAlert } from "../lib/audit.js";
import { ddb, newId, nowIso, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import { getProfile } from "../lib/ledger.js";
import { projectAccess } from "../lib/workspaces.js";
import { setPhased } from "../worker/phased.js";
import { can } from "@codaq/core";
import { DAY, HOUR, hit, MINUTE, slidingHit } from "../lib/rate.js";
import { getSecurityReport } from "../lib/security-reports.js";
import { send, sendTo } from "../lib/ws.js";
import { activeTask, attach, startLive } from "../lib/live.js";
import { holdDetails, pendingSecretRequest, putDecision, putDetails, putSteer, resolveSecretRequest, type SecretOutcome } from "../lib/interaction.js";
import { cleanDetails } from "@codaq/core";
import { MAX_VALUE, ProjectEnvError, setProjectVar } from "../lib/project-env.js";
import { cancelKey, type GenerateJob } from "../worker/generate.js";
import { isModelEnabled, platformConfig } from "../lib/platform-config.js";
import { approvedModels } from "../lib/model-access.js";
import { securityPolicy, signal } from "../lib/security.js";
import { countDenial } from "../lib/http.js";
import { compactTimeline } from "../agent/timeline-events.js";

const lambda = new LambdaClient({});
let verifier: ReturnType<typeof CognitoJwtVerifier.create<{ userPoolId: string; tokenUse: "id"; clientId: string }>> | null = null;

const ok: APIGatewayProxyResultV2 = { statusCode: 200, body: "" };

type ConnectEvent = APIGatewayProxyWebsocketEventV2 & { queryStringParameters?: Record<string, string> };

/** $connect: browsers can't set WS headers, so the Cognito ID token comes as ?token=. */
export async function connect(event: ConnectEvent): Promise<APIGatewayProxyResultV2> {
  const token = event.queryStringParameters?.token;
  if (!token) return { statusCode: 401, body: "Unauthorized" };
  verifier ??= CognitoJwtVerifier.create({ userPoolId: env.userPoolId, tokenUse: "id", clientId: env.userPoolClientId });
  let sub: string;
  try {
    sub = (await verifier.verify(token)).sub;
  } catch {
    return { statusCode: 401, body: "Unauthorized" };
  }
  // Closed (pending deletion) and banned accounts can't open the editor, even with a still-valid token.
  const status = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.user(sub), ProjectionExpression: "#s", ExpressionAttributeNames: { "#s": "status" } }))).Item?.status;
  if (status === "PENDING_DELETION" || status === "BANNED") return { statusCode: 403, body: "Account closed" };
  // At most 30 connection attempts per user per minute.
  if ((await hit("WS_CONNECT", sub, MINUTE)) > 30) return { statusCode: 429, body: "Too many connections" };
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: {
        ...keys.connection(event.requestContext.connectionId),
        GSI1PK: `USER#${sub}`,
        GSI1SK: `CONN#${event.requestContext.connectionId}`,
        sub,
        connectedAt: nowIso(),
        ttl: ttlIn(3 * 3600),
      },
    }),
  );
  return ok;
}

export async function disconnect(event: APIGatewayProxyWebsocketEventV2): Promise<APIGatewayProxyResultV2> {
  // Why API Gateway closed it (client close, idle timeout, 2-hour limit…), to trace dropped editors.
  const rc = event.requestContext as { connectionId: string; disconnectStatusCode?: number; disconnectReason?: string; connectedAt?: number };
  console.log(JSON.stringify({ event: "WS_DISCONNECT", connectionId: rc.connectionId, code: rc.disconnectStatusCode ?? null, reason: rc.disconnectReason ?? null, connectedForSec: rc.connectedAt ? Math.round((Date.now() - rc.connectedAt) / 1000) : null }));
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: keys.connection(event.requestContext.connectionId) }));
  return ok;
}

/** The text of a Plan-mode reply on this project (one of its recent turns), or null. */
async function planText(projectId: string, generationId: string): Promise<string | null> {
  const r = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :g)", ExpressionAttributeValues: { ":pk": `PROJECT#${projectId}`, ":g": "GEN#" }, ScanIndexForward: false, Limit: 20 }));
  const g = (r.Items ?? []).find((i) => i.generationId === generationId && i.intent === "plan");
  return typeof g?.message === "string" && g.message.trim() ? g.message.slice(0, 8000) : null;
}

async function connectionSub(connectionId: string): Promise<string | null> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.connection(connectionId) }));
  return (r.Item?.sub as string | undefined) ?? null;
}

const Generate = z.object({
  action: z.literal("generate"),
  projectId: z.string().min(1).max(64),
  prompt: z.string().trim().min(1).max(8000),
  model: z.string().max(64).default("auto"),
  /** Present when the agent is auto-fixing an error; feeds the loop breaker. */
  fixError: z.string().max(4000).optional(),
  /** "auto" = autonomous mode: the agent never stops to ask for permission. */
  autonomy: z.enum(["ask", "auto"]).default("ask"),
  /** "Fix with Codaq" on blocking security findings (free). The prompt is set by the server. */
  securityFix: z.boolean().optional(),
  /** Plan mode: a plan to approve, nothing is changed. */
  plan: z.boolean().optional(),
  /** Spec mode: write requirements, design and tasks under .codaq/specs/ (nothing else changes). */
  spec: z.boolean().optional(),
  /** Running a task of a spec ("Run task 2…" / "Run all remaining tasks…"): always the agent. */
  specTask: z.boolean().optional(),
  /** "Keep fixing" a draft whose checks failed (capability safeDrafts). */
  draftId: z.string().regex(/^[\w-]{4,64}$/).optional(),
  /** "Build this plan": the Plan-mode reply to build. The chat shows only the short prompt. */
  planFrom: z.string().min(1).max(64).optional(),
  /** "Build this plan" after the user edited, reordered, added or deleted steps on the plan card. */
  planSteps: z.array(z.string().trim().min(2).max(200)).min(1).max(20).optional(),
  /** The editor draws the Build Board (structured events). Used when the stage has buildBoard on. */
  board: z.boolean().optional(),
  /** Images/videos uploaded with POST /attachments (ids). */
  attachments: z.array(z.string().regex(/^[0-9a-f]{20}$/)).max(4).optional(),
  /** Phased build: start (or continue with) phase `run` of the project's SPEC.md. */
  phase: z.object({ run: z.number().int().min(1).max(20), mode: z.enum(["auto", "ask"]).default("ask") }).optional(),
});
/** Phased build: switch between auto-continue and asking after each phase (takes effect at the next phase boundary). */
const PhaseMode = z.object({ action: z.literal("phase_mode"), projectId: z.string().min(1).max(64), mode: z.enum(["auto", "ask"]) });
const Stop = z.object({ action: z.literal("stop"), generationId: z.string().min(1).max(64) });
/** An editor opened (or came back to) a project: attach it to the task running there, if any. */
const Subscribe = z.object({ action: z.literal("subscribe"), projectId: z.string().min(1).max(64) });
/** A message for a task that is already running ("live steering"). */
const Steer = z.object({ action: z.literal("steer"), generationId: z.string().min(1).max(64), clientId: z.string().regex(/^[\w-]{4,64}$/), text: z.string().trim().min(1).max(4000) });
/** The user's answer to a permission request. */
const Permission = z.object({ action: z.literal("permission"), generationId: z.string().min(1).max(64), requestId: z.string().regex(/^[\w-]{4,64}$/), decision: z.enum(["approved", "denied"]), /** "Modify": what to do instead. */ note: z.string().trim().min(1).max(2000).optional() });

/** Build Board steering: pause/resume, plan edits, "Revert to here", "Reject this change". */
const BoardOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("pause") }),
  z.object({ op: z.literal("resume") }),
  z.object({ op: z.literal("plan"), steps: z.array(z.object({ id: z.string().regex(/^p\d{1,4}$/).optional(), title: z.string().trim().min(2).max(200) })).min(1).max(20) }),
  z.object({ op: z.literal("revert"), checkpointId: z.string().regex(/^step-[\w-]{4,80}$/) }),
  z.object({ op: z.literal("reject_edit"), eventId: z.string().regex(/^t-[\w-]{1,80}$/) }),
]);
export const Board = z.object({ action: z.literal("board"), generationId: z.string().min(1).max(64), clientId: z.string().regex(/^[\w-]{4,64}$/), control: BoardOp });
/** The user's answer to request_secret: the value (stored encrypted here, never sent to the worker) or null to skip. */
/** Answer to a business-details request (brand name, address, phone…), or skip. */
export const Details = z.object({
  action: z.literal("details"),
  generationId: z.string().min(1).max(64),
  requestId: z.string().regex(/^[\w-]{4,64}$/),
  values: z.record(z.string().max(40), z.string().max(300)).optional(),
  skip: z.boolean().optional(),
  /** The user started typing: hold the countdown (once, server-limited). */
  hold: z.boolean().optional(),
});
export const Secret = z.object({
  action: z.literal("secret"),
  generationId: z.string().min(1).max(64),
  requestId: z.string().regex(/^[\w-]{4,64}$/),
  value: z.string().min(1).max(MAX_VALUE).nullable(),
});

/**
 * Stores the value straight into the project's encrypted environment (the owner's, for a
 * collaborator's task), then marks the request answered. The worker only learns saved/skipped.
 */
async function saveSecret(connectionId: string, sub: string, msg: z.infer<typeof Secret>) {
  const { generationId, requestId, value } = msg;
  if ((await hit("SECRET", sub, MINUTE)) > 20) {
    await send(connectionId, { type: "notice", generationId, requestId, message: "Too many attempts. Wait a moment and try again." });
    return;
  }
  const req = await pendingSecretRequest(sub, generationId, requestId);
  if (!req) {
    await send(connectionId, { type: "notice", generationId, requestId, message: "This key request has expired or was already answered." });
    return;
  }
  let status: SecretOutcome = "skipped";
  if (value !== null) {
    // A key goes into the owner's project: only the owner or a workspace admin may set one.
    const role = await projectAccess(sub, req.projectId).then((a) => a.role).catch(() => null);
    if (!role || !can(role, "secrets")) {
      await send(connectionId, { type: "notice", generationId, requestId, message: "Only the workspace owner or an admin can save secret keys. Ask them to add it in Settings, or skip it." });
      return;
    }
    try {
      await setProjectVar(req.ownerSub, req.projectId, req.name, value);
      status = "saved";
    } catch (e) {
      // Only the message is reported (it names the variable, never the value).
      const message = e instanceof ProjectEnvError ? e.message : "The key couldn't be saved. Try again.";
      if (!(e instanceof ProjectEnvError)) console.error("secret save failed", { generationId, name: req.name, error: (e as Error).name });
      await send(connectionId, { type: "notice", generationId, requestId, message });
      return;
    }
  }
  await resolveSecretRequest(sub, generationId, requestId, status).catch(() => undefined); // answered twice: first wins
  if (status === "saved") await audit({ actor: sub, action: "PROJECT_ENV_SET", target: req.projectId, details: { key: req.name, via: "agent" } });
}

/** $default route: dispatches {action: "generate" | "stop"} messages. */
export async function message(event: APIGatewayProxyWebsocketEventV2): Promise<APIGatewayProxyResultV2> {
  const connectionId = event.requestContext.connectionId;
  const sub = await connectionSub(connectionId);
  if (!sub) return { statusCode: 401, body: "" };

  let body: unknown;
  try {
    body = JSON.parse(event.body ?? "{}");
  } catch {
    await send(connectionId, { type: "error", code: "INVALID_JSON", message: "Invalid message" });
    return ok;
  }

  const stop = Stop.safeParse(body);
  if (stop.success) {
    // The worker honours a Stop recorded for the task's owner. Someone following the task in a
    // shared workspace (their connection is attached to it) may stop it on the owner's behalf if
    // their role can still edit the project. Nobody else records anything against someone's task.
    const live = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `LIVE#${stop.data.generationId}`, SK: "LIVE" }, ProjectionExpression: "#s, conns, projectId", ExpressionAttributeNames: { "#s": "sub" } }))).Item as { sub?: string; conns?: string[]; projectId?: string } | undefined;
    let owner = sub;
    if (live?.sub && live.sub !== sub) {
      const following = (live.conns ?? []).includes(connectionId);
      const role = following && live.projectId ? await projectAccess(sub, live.projectId).then((a) => a.role).catch(() => null) : null;
      if (!role || !can(role, "edit")) {
        if (following) await sendTo(connectionId, { type: "error", code: "ROLE_FORBIDDEN", message: "Viewers can't stop tasks on this project." });
        return ok;
      }
      owner = live.sub;
    }
    // First writer wins: another account that knows the id can't replace the owner's Stop.
    await ddb
      .send(
        new PutCommand({
          TableName: env.tableName,
          Item: { ...cancelKey(stop.data.generationId), sub: owner, stoppedBy: sub, ttl: ttlIn(3600) },
          ConditionExpression: "attribute_not_exists(PK) OR #s = :sub",
          ExpressionAttributeNames: { "#s": "sub" },
          ExpressionAttributeValues: { ":sub": owner },
        }),
      )
      .catch((e) => {
        if ((e as { name?: string }).name !== "ConditionalCheckFailedException") throw e;
      });
    // Tell the app at once (it shows "Stopping…"); the task stops at its next step.
    await sendTo(connectionId, { type: "stop_ack", generationId: stop.data.generationId });
    return ok;
  }

  const subscribe = Subscribe.safeParse(body);
  if (subscribe.success) {
    const { projectId } = subscribe.data;
    if ((await hit("WS_SUBSCRIBE", sub, MINUTE)) > 60) return ok;
    try {
      await projectAccess(sub, projectId);
    } catch {
      await sendTo(connectionId, { type: "idle", projectId });
      return ok;
    }
    const t = await attach(projectId, connectionId);
    if (!t) {
      await sendTo(connectionId, { type: "idle", projectId });
      return ok;
    }
    await sendTo(connectionId, {
      type: "resume",
      generationId: t.generationId,
      projectId,
      prompt: t.prompt,
      startedAt: t.startedAt,
      mode: t.mode,
      stage: t.stage,
      modelLabel: t.modelLabel,
      // Older apps rebuild their activity list from the transcript; current ones use the timeline.
      transcript: (t.transcript ?? "").length > 40_000 ? (t.transcript ?? "").slice(-40_000) : (t.transcript ?? ""),
      timeline: compactTimeline(t.timeline ?? [], 60_000),
      pending: Object.values(t.pending ?? {}),
    });
    return ok;
  }

  const steer = Steer.safeParse(body);
  if (steer.success) {
    if ((await hit("STEER", sub, MINUTE)) > 20) {
      await send(connectionId, { type: "error", generationId: steer.data.generationId, code: "RATE_LIMITED", message: "You're sending messages too quickly. Wait a moment." });
      return ok;
    }
    await putSteer(sub, steer.data.generationId, steer.data.clientId, steer.data.text);
    return ok;
  }
  const board = Board.safeParse(body);
  if (board.success) {
    if ((await hit("STEER", sub, MINUTE)) > 20) {
      await send(connectionId, { type: "error", generationId: board.data.generationId, code: "RATE_LIMITED", message: "You're sending changes too quickly. Wait a moment." });
      return ok;
    }
    const c = board.data.control;
    await putSteer(sub, board.data.generationId, board.data.clientId, c.op, c);
    return ok;
  }
  const perm = Permission.safeParse(body);
  if (perm.success) {
    await putDecision(sub, perm.data.generationId, perm.data.requestId, perm.data.decision, perm.data.note);
    return ok;
  }
  const phaseMode = PhaseMode.safeParse(body);
  if (phaseMode.success) {
    const role = await projectAccess(sub, phaseMode.data.projectId).then((a) => a.role).catch(() => null);
    if (!role || !can(role, "edit")) {
      await send(connectionId, { type: "error", code: "FORBIDDEN", message: "You can't change how this project is built." });
      return ok;
    }
    await setPhased(phaseMode.data.projectId, { mode: phaseMode.data.mode });
    await send(connectionId, { type: "notice", generationId: "", message: phaseMode.data.mode === "ask" ? "Codaq will stop after the phase it's on and ask before starting the next one." : "Codaq will carry on to the next phase on its own when each phase passes its tests." });
    return ok;
  }
  const details = Details.safeParse(body);
  if (details.success) {
    if (details.data.hold) {
      await holdDetails(sub, details.data.generationId, details.data.requestId);
      return ok;
    }
    const values = cleanDetails(details.data.values ?? {});
    await putDetails(sub, details.data.generationId, details.data.requestId, { values, skip: Boolean(details.data.skip) || Object.keys(values).length === 0 });
    return ok;
  }
  const secret = Secret.safeParse(body);
  if (secret.success) {
    await saveSecret(connectionId, sub, secret.data);
    return ok;
  }
  // Never echo a malformed secret message back or log it: it may contain the value.
  if ((body as { action?: unknown } | null)?.action === "secret") {
    await send(connectionId, { type: "notice", generationId: "", message: "The key must be 1-8000 characters." });
    return ok;
  }

  const parsed = Generate.safeParse(body);
  if (!parsed.success) {
    await send(connectionId, { type: "error", code: "VALIDATION_ERROR", message: "Invalid request" });
    return ok;
  }
  const req = parsed.data;
  // Secrets pasted into the chat never go further: not stored, not shown again, not sent to a
  // model. A message that is only a key gets an explanation instead of a task.
  const masked = maskChatSecrets(req.prompt);
  if (masked.found) {
    if (onlySecrets(req.prompt)) {
      await send(connectionId, { type: "error", code: "SECRET_REMOVED", message: SECRET_REMOVED_MESSAGE });
      return ok;
    }
    req.prompt = masked.text;
  }
  if (
    req.model !== "auto" &&
    !isModeChoice(req.model) &&
    !parseByokChoice(req.model) &&
    !(isModelId(req.model) && MODELS[req.model].selectable && (await isModelEnabled(req.model)) && modelReachable(req.model, await approvedModels().catch(() => [])))
  ) {
    await send(connectionId, { type: "error", code: "INVALID_MODEL", message: "That model isn't available right now. Choose another model or Auto." });
    return ok;
  }
  const config = await platformConfig();
  if (!config.features.generation) {
    await send(connectionId, { type: "error", code: "FEATURE_DISABLED", message: config.maintenanceMessage });
    return ok;
  }

  // Prompt rate: a burst gets a short "slow down" and, once per minute, a temporary throttle
  // (1 task at a time for a few minutes). It never suspends the account: fast typists and
  // retries happen; automation is what the risk engine is for.
  const [policy, profile] = await Promise.all([securityPolicy(), getProfile(sub)]);
  if (!profile || profile.status !== "ACTIVE") {
    await send(connectionId, { type: "error", code: "ACCOUNT_BLOCKED", message: `Your account is paused. Contact ${env.supportEmail}.` });
    return ok;
  }
  const restriction = activeRestriction(profile);
  if (restriction === "restricted") {
    await send(connectionId, { type: "error", code: "ACCOUNT_RESTRICTED", message: "New tasks are paused on your account while our team reviews some recent activity. You can still view and export your work, or appeal from Settings." });
    return ok;
  }
  const limit = restriction === "throttled" ? policy.usage.throttledPromptsPerMinute : policy.usage.promptsPerMinute;
  const perMinute = await slidingHit("PROMPT", sub, MINUTE);
  if (perMinute > limit) {
    if (perMinute === limit + 1 || perMinute % 10 === 0) {
      await signal({ kind: "prompt_rate", sub, note: `${perMinute} prompts/min (limit ${limit})`, floor: "throttle", action: "ai_task" });
      if (perMinute === limit + 1) await fraudAlert({ sub, kind: "PROMPT_RATE", details: { perMinute, limit, response: `throttled ${policy.throttleMinutes} min` } }).catch(() => undefined);
    }
    await send(connectionId, {
      type: "error",
      code: "RATE_LIMITED",
      message: "You're sending prompts very quickly, so we've slowed things down for a few minutes. Wait a moment and try again.",
    });
    return ok;
  }

  // Acceptable use: only clear requests to build something harmful are refused (no account
  // action from one refusal); borderline wording is allowed and recorded as a weak signal.
  // Monitor mode: refusals are recorded as "would block" (for the false-positive review) and the
  // task runs, except child sexual abuse material, which is always refused.
  const aup = screenPrompt(req.prompt);
  if (aup.verdict === "block") {
    const enforce = policy.mode === "enforce" || aup.categories.includes("csam");
    await signal({ kind: "acceptable_use", sub, note: `${enforce ? "" : "monitor, would block: "}${aup.categories.join(",")}`, details: { projectId: req.projectId, categories: aup.categories, enforced: enforce, prompt: req.prompt.slice(0, 300) }, action: "ai_task", ...(enforce ? {} : { recordOnly: true }) });
    if (enforce) {
      await send(connectionId, { type: "error", code: "CONTENT_BLOCKED", message: AUP_BLOCK_MESSAGE });
      return ok;
    }
  }
  if (aup.verdict === "review") void signal({ kind: "acceptable_use_review", sub, note: aup.categories.join(","), details: { projectId: req.projectId, categories: aup.categories }, action: "ai_task" });
  if (promptInjection(req.prompt)) void signal({ kind: "prompt_injection", sub, details: { projectId: req.projectId }, action: "ai_task" });

  // Loop breaker: the same error auto-fixed 5 times stops and asks the user to step in.
  if (req.fixError) {
    const attempts = await hit("FIXSIG", `${req.projectId}#${errorSignature(req.fixError)}`, HOUR);
    if (shouldBreakLoop(attempts)) {
      await fraudAlert({ sub, kind: "LOOP_BREAKER", details: { projectId: req.projectId, attempts } });
      if (attempts === 5) void signal({ kind: "loop_breaker", sub, details: { projectId: req.projectId }, recordOnly: true });
      await send(connectionId, {
        type: "error",
        code: "LOOP_DETECTED",
        message:
          "Codaq tried to fix this same error 5 times without success, so we stopped to save your credits. Describe what you expect, or try a different approach.",
      });
      return ok;
    }
  }

  // Owner or collaborator (workspace member); anything else is "not found".
  let access: Awaited<ReturnType<typeof projectAccess>>;
  try {
    access = await projectAccess(sub, req.projectId);
  } catch {
    await countDenial(sub, `/projects/${req.projectId}`).catch(() => undefined);
    await send(connectionId, { type: "error", code: "PROJECT_NOT_FOUND", message: "Project not found." });
    return ok;
  }
  if (!can(access.role, "edit")) {
    await send(connectionId, { type: "error", code: "ROLE_FORBIDDEN", message: "Viewers can't use the AI on this project. Ask the owner or an admin for the Developer role." });
    return ok;
  }

  if (req.securityFix) {
    // Free to the customer, so bounded: per project here, per account atomically in reserve().
    const report = await getSecurityReport(req.projectId, access.project.version).catch(() => null);
    if (report && !report.blocked) {
      await send(connectionId, { type: "error", code: "NOTHING_TO_FIX", message: "There are no Critical or High security problems to fix in the current version." });
      return ok;
    }
    if ((await hit("SECFIX", req.projectId, DAY)) > 5) {
      await send(connectionId, { type: "error", code: "LOOP_DETECTED", message: "Codaq has already tried to fix this project's security problems many times today. Describe the fix you want, or contact support." });
      return ok;
    }
  }

  // Attached files must be the caller's own, fully uploaded (lib/attachments.ts).
  let attachments: Attachment[] = [];
  if (req.attachments?.length && !req.securityFix) {
    try {
      attachments = await resolveAttachments(sub, req.attachments);
    } catch (e) {
      await send(connectionId, { type: "error", code: (e as HttpError).code ?? "ATTACHMENT_NOT_FOUND", message: (e as Error).message });
      return ok;
    }
  }

  // One task per project at a time: two tasks editing the same files race and waste credit (seen when
  // "Continue" was sent twice). Messages for the running task go to it as live steering instead.
  const running = await activeTask(req.projectId).catch(() => null);
  if (running) {
    await send(connectionId, { type: "error", code: "TASK_RUNNING", message: "Codaq is already working on this project. Send your message while it works and it will read it, or press Stop first." });
    return ok;
  }

  // "Build this plan": the agent gets the approved plan's full text; the chat keeps the short prompt.
  let approvedPlan: string | null = null;
  if (req.planFrom && !req.securityFix && !req.fixError) {
    approvedPlan = await planText(req.projectId, req.planFrom);
    if (!approvedPlan) {
      await send(connectionId, { type: "error", code: "PLAN_NOT_FOUND", message: "That plan isn't available any more. Ask Codaq for a new plan." });
      return ok;
    }
    if (req.planSteps?.length) approvedPlan += `\n\nThe user edited the steps before building. Build exactly these steps, in this order (they replace the steps above):\n${req.planSteps.map((t) => `- ${t}`).join("\n")}`;
  }

  const job: GenerateJob = {
    sub,
    ownerSub: access.ownerSub,
    connectionId,
    generationId: newId(),
    projectId: req.projectId,
    prompt: req.securityFix ? "Fix the security problems Codaq's security gate found." : req.fixError ? `${req.prompt}\n\nError to fix:\n${req.fixError}` : approvedPlan ? `${req.prompt}\n\n${approvedPlan}` : req.prompt,
    ...(approvedPlan ? { displayPrompt: req.prompt } : {}),
    model: req.model,
    fix: Boolean(req.fixError),
    autonomy: req.autonomy,
    ...(attachments.length ? { attachments } : {}),
    ...(req.spec && !req.securityFix && !req.fixError ? { specOnly: true } : req.plan && !req.securityFix && !req.fixError ? { planOnly: true } : {}),
    ...(req.specTask && !req.spec && !req.securityFix && !req.fixError ? { specTask: true } : {}),
    ...(req.securityFix ? { securityFix: true, model: "auto" } : {}),
    ...(req.draftId && !req.securityFix ? { draftId: req.draftId } : {}),
    ...(req.phase && !req.securityFix && !req.fixError ? { phase: { run: req.phase.run, mode: req.phase.mode } } : {}),
    ...(req.board ? { board: true } : {}),
  };
  // Phased build: starting a phase is the user choosing auto-continue or ask-after-each-phase.
  if (job.phase) await setPhased(req.projectId, { mode: job.phase.mode }).catch(() => undefined);
  if (masked.found) await send(connectionId, { type: "notice", generationId: job.generationId, message: SECRET_REMOVED_MESSAGE });
  // So an editor that leaves and comes back (or another tab) can follow the task (lib/live.ts).
  await startLive({ generationId: job.generationId, projectId: req.projectId, sub, prompt: req.securityFix ? "Fix the security problems found by the security check." : req.prompt, connectionId }).catch((e) =>
    console.warn("live start failed", (e as Error).name),
  );
  // Async hand-off: the worker can stream for minutes; this route must answer within 29s.
  await lambda.send(
    new InvokeCommand({
      FunctionName: env.workerFunctionName,
      InvocationType: "Event",
      Payload: Buffer.from(JSON.stringify(job)),
    }),
  );
  return ok;
}
