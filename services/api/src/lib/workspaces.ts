/**
 * Workspaces and collaborators.
 *
 * Every project is stored under its OWNER (USER#<owner>/PROJECT#<id>, S3 projects/<owner>/…) and
 * that never changes. A workspace groups an owner's projects; on Scale and up the owner can invite
 * collaborators (editors) by email. An editor reaches a project only through projectAccess(),
 * which requires ALL of:
 *   - the project is in a workspace, and the workspace belongs to the project's owner,
 *   - the caller has a membership record in that workspace,
 *   - the owner's account is open and on a plan that includes collaborators.
 * Anything else is "not found". Editors can view, edit and run the agent (on their own credits);
 * publishing, deploying, secrets, settings, deleting and inviting stay with the owner.
 *
 * Records (main table):
 *   WORKSPACE#<id> / META              { workspaceId, name, ownerSub }  GSI1 USER#<owner> / WORKSPACE#<id>
 *   WORKSPACE#<id> / MEMBER#<sub>      { sub, email, role }             GSI1 USER#<sub>   / WSMEMBER#<id>
 *   WORKSPACE#<id> / INVITE#<inviteId> { email, tokenHash, expiresAt }
 *   WORKSPACE#<id> / PROJECT#<pid>     { ownerSub, projectId }          (collaborator listing)
 *   WSINVITE#<tokenHash> / INVITE      { workspaceId, inviteId, email, expiresAt }
 */
import { createHash, randomBytes } from "node:crypto";
import { BatchGetCommand, DeleteCommand, GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { canonicalEmail, keys, limitsFor, type PlanId } from "@codaq/core";
import { ddb, newId, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";
import { getProfile } from "./ledger.js";
import type { Project } from "./projects.js";

export type WorkspaceRole = "owner" | "editor";
export const PERSONAL = "personal";
const INVITE_DAYS = 7;

const meta = (id: string) => ({ PK: `WORKSPACE#${id}`, SK: "META" });
const memberKey = (id: string, sub: string) => ({ PK: `WORKSPACE#${id}`, SK: `MEMBER#${sub}` });
const pointerKey = (id: string, projectId: string) => ({ PK: `WORKSPACE#${id}`, SK: `PROJECT#${projectId}` });
const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const live = (status?: string) => status === "ACTIVE" || status === "PAUSED" || status === "FLAGGED_FOR_FRAUD";

async function queryAll(input: ConstructorParameters<typeof QueryCommand>[0]) {
  const out: Record<string, unknown>[] = [];
  let cursor: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(new QueryCommand({ ...input, ExclusiveStartKey: cursor }));
    out.push(...(r.Items ?? []));
    cursor = r.LastEvaluatedKey;
  } while (cursor);
  return out;
}

export async function getWorkspace(id: string) {
  const w = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: meta(id), ConsistentRead: true }))).Item;
  return w ? (w as { workspaceId: string; name: string; ownerSub: string; createdAt: string }) : null;
}

/** The workspace, if the caller owns it; otherwise 404 (never reveal other accounts' workspaces). */
export async function ownedWorkspace(sub: string, id: string) {
  const w = await getWorkspace(id);
  if (!w || w.ownerSub !== sub) throw new HttpError(404, "WORKSPACE_NOT_FOUND");
  return w;
}

async function membership(id: string, sub: string) {
  return (await ddb.send(new GetCommand({ TableName: env.tableName, Key: memberKey(id, sub), ConsistentRead: true }))).Item as { role: WorkspaceRole } | undefined;
}

/** Collaborators are allowed only while the owner's account is open and on a plan with members. */
async function ownerAllowsMembers(ownerSub: string): Promise<boolean> {
  const p = await getProfile(ownerSub);
  return Boolean(p && live(p.status) && limitsFor(p.plan).membersPerWorkspace > 0);
}

export interface ProjectAccess {
  project: Project & { workspaceId?: string };
  ownerSub: string;
  role: WorkspaceRole;
}

/**
 * The single gate for opening a project. Own projects first; then a collaborator's access through
 * a workspace, re-checked from the database on every call. Returns 404 for anything else.
 */
export async function projectAccess(callerSub: string, projectId: string): Promise<ProjectAccess> {
  const own = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.project(callerSub, projectId) }))).Item;
  if (own && !own.deleted) return { project: own as ProjectAccess["project"], ownerSub: callerSub, role: "owner" };

  const notFound = new HttpError(404, "PROJECT_NOT_FOUND");
  const idx = await ddb.send(
    new QueryCommand({ TableName: env.tableName, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :p AND GSI1SK = :m", ExpressionAttributeValues: { ":p": `PROJECT#${projectId}`, ":m": "META" }, Limit: 2 }),
  );
  const ref = (idx.Items ?? []).find((i) => String(i.PK).startsWith("USER#"));
  if (!ref) throw notFound;
  const ownerSub = String(ref.PK).slice("USER#".length);
  if (ownerSub === callerSub) throw notFound;
  const project = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.project(ownerSub, projectId), ConsistentRead: true }))).Item as ProjectAccess["project"] | undefined;
  const wsId = project?.workspaceId;
  if (!project || (project as { deleted?: boolean }).deleted || !wsId) throw notFound;
  const [ws, member] = await Promise.all([getWorkspace(wsId), membership(wsId, callerSub)]);
  if (!ws || ws.ownerSub !== ownerSub || !member) throw notFound;
  if (!(await ownerAllowsMembers(ownerSub))) throw notFound;
  return { project, ownerSub, role: member.role === "owner" ? "owner" : "editor" };
}

/** Owner-only actions (publish, deploy, secrets, settings, delete). */
export function requireOwner(a: ProjectAccess) {
  if (a.role !== "owner") throw new HttpError(403, "OWNER_ONLY", "Only the project's owner can do this.");
}

// ───────────────────────── Workspaces ─────────────────────────

export async function listWorkspaces(sub: string) {
  const memberships = await queryAll({ TableName: env.tableName, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :u AND begins_with(GSI1SK, :w)", ExpressionAttributeValues: { ":u": `USER#${sub}`, ":w": "WSMEMBER#" } });
  const out = [];
  for (const m of memberships) {
    if (m.sub !== sub) continue;
    const id = String(m.GSI1SK).slice("WSMEMBER#".length);
    const ws = await getWorkspace(id);
    if (!ws) continue;
    const role = ws.ownerSub === sub ? "owner" : "editor";
    if (role === "editor" && !(await ownerAllowsMembers(ws.ownerSub))) continue;
    const owner = role === "editor" ? await getProfile(ws.ownerSub) : null;
    out.push({ workspaceId: id, name: ws.name, role, ownerName: owner ? owner.name || owner.email.split("@")[0] : undefined, createdAt: ws.createdAt });
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function createWorkspace(sub: string, name: string) {
  const profile = await getProfile(sub);
  if (!profile) throw new HttpError(404, "PROFILE_NOT_FOUND");
  const limit = limitsFor(profile.plan).extraWorkspaces;
  if (limit === 0) throw new HttpError(403, "PLAN_REQUIRED", "New workspaces are available on Pay as you go and every paid plan.", { requiredPlan: "PAYG" });
  const owned = (await listWorkspaces(sub)).filter((w) => w.role === "owner");
  if (owned.length >= limit) throw new HttpError(403, "WORKSPACE_LIMIT", `Your plan includes ${limit} workspaces.`);
  const id = newId();
  const now = nowIso();
  await ddb.send(
    new TransactWriteCommand({
      TransactItems: [
        { Put: { TableName: env.tableName, Item: { ...meta(id), type: "WORKSPACE", workspaceId: id, name, ownerSub: sub, createdAt: now, GSI1PK: `USER#${sub}`, GSI1SK: `WORKSPACE#${id}` }, ConditionExpression: "attribute_not_exists(PK)" } },
        { Put: { TableName: env.tableName, Item: { ...memberKey(id, sub), type: "WORKSPACE_MEMBER", sub, email: profile.email, role: "owner", joinedAt: now, GSI1PK: `USER#${sub}`, GSI1SK: `WSMEMBER#${id}` } } },
      ],
    }),
  );
  return { workspaceId: id, name, role: "owner" as const, createdAt: now };
}

export async function renameWorkspace(sub: string, id: string, name: string) {
  await ownedWorkspace(sub, id);
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: meta(id), UpdateExpression: "SET #n = :n", ExpressionAttributeNames: { "#n": "name" }, ExpressionAttributeValues: { ":n": name } }));
}

/** Deletes a workspace: its projects move back to the owner's personal workspace; members lose access. */
export async function deleteWorkspace(sub: string, id: string) {
  await ownedWorkspace(sub, id);
  const items = await queryAll({ TableName: env.tableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `WORKSPACE#${id}` } });
  for (const i of items) {
    if (String(i.SK).startsWith("PROJECT#")) {
      await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: keys.project(sub, String(i.projectId)), UpdateExpression: "REMOVE workspaceId", ConditionExpression: "attribute_exists(PK)" })).catch(() => undefined);
    }
    if (String(i.SK).startsWith("INVITE#") && i.tokenHash) await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `WSINVITE#${i.tokenHash}`, SK: "INVITE" } }));
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: i.PK, SK: i.SK } }));
  }
}

/** Puts one of the owner's projects into a workspace (or back to personal). */
export async function moveProject(sub: string, projectId: string, workspaceId: string) {
  const project = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.project(sub, projectId) }))).Item;
  if (!project || project.deleted) throw new HttpError(404, "PROJECT_NOT_FOUND");
  const from = project.workspaceId as string | undefined;
  if (workspaceId !== PERSONAL) await ownedWorkspace(sub, workspaceId);
  if (from) await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: pointerKey(from, projectId) }));
  if (workspaceId === PERSONAL) {
    await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: keys.project(sub, projectId), UpdateExpression: "REMOVE workspaceId" }));
  } else {
    await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: keys.project(sub, projectId), UpdateExpression: "SET workspaceId = :w", ExpressionAttributeValues: { ":w": workspaceId } }));
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...pointerKey(workspaceId, projectId), type: "WORKSPACE_PROJECT", ownerSub: sub, projectId } }));
  }
}

/** Projects shared with the caller through workspaces they're a collaborator in. */
export async function sharedProjects(sub: string): Promise<(Project & { workspaceId: string; shared: true; role: "editor" })[]> {
  const out: (Project & { workspaceId: string; shared: true; role: "editor" })[] = [];
  for (const w of (await listWorkspaces(sub)).filter((x) => x.role === "editor")) {
    const ws = await getWorkspace(w.workspaceId);
    if (!ws) continue;
    const ptrs = await queryAll({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)", ExpressionAttributeValues: { ":pk": `WORKSPACE#${w.workspaceId}`, ":p": "PROJECT#" } });
    const wanted = ptrs.filter((p) => p.ownerSub === ws.ownerSub).map((p) => keys.project(ws.ownerSub, String(p.projectId)));
    for (let i = 0; i < wanted.length; i += 100) {
      const r = await ddb.send(new BatchGetCommand({ RequestItems: { [env.tableName]: { Keys: wanted.slice(i, i + 100) } } }));
      for (const p of r.Responses?.[env.tableName] ?? []) {
        // Strict: only projects that still sit in THIS workspace and belong to its owner.
        if (p.deleted || p.workspaceId !== w.workspaceId || String(p.PK) !== `USER#${ws.ownerSub}`) continue;
        out.push({ ...(p as Project), workspaceId: w.workspaceId, shared: true, role: "editor" });
      }
    }
  }
  return out;
}

// ───────────────────────── Members & invitations ─────────────────────────

export async function listMembers(sub: string, id: string) {
  const ws = await getWorkspace(id);
  const me = ws ? await membership(id, sub) : undefined;
  if (!ws || !me) throw new HttpError(404, "WORKSPACE_NOT_FOUND");
  const items = await queryAll({ TableName: env.tableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `WORKSPACE#${id}` } });
  const members = items.filter((i) => String(i.SK).startsWith("MEMBER#")).map((m) => ({ sub: String(m.sub), email: String(m.email), role: m.role as WorkspaceRole, joinedAt: String(m.joinedAt) }));
  const invites =
    ws.ownerSub === sub
      ? items.filter((i) => String(i.SK).startsWith("INVITE#") && String(i.expiresAt) > nowIso()).map((i) => ({ inviteId: String(i.SK).slice(7), email: String(i.email), expiresAt: String(i.expiresAt) }))
      : [];
  return { workspace: { workspaceId: id, name: ws.name, role: ws.ownerSub === sub ? "owner" : "editor" }, members, invites };
}

export async function inviteMember(sub: string, id: string, email: string): Promise<{ inviteId: string; token: string; expiresAt: string; workspaceName: string; ownerName: string }> {
  const ws = await ownedWorkspace(sub, id);
  const owner = await getProfile(sub);
  const limit = limitsFor((owner?.plan ?? "FREE") as PlanId).membersPerWorkspace;
  if (limit === 0) throw new HttpError(403, "PLAN_REQUIRED", "Inviting collaborators is available on the Scale plan and higher.", { requiredPlan: "SCALE" });
  const lower = email.trim().toLowerCase();
  if (owner && canonicalEmail(owner.email) === canonicalEmail(lower)) throw new HttpError(400, "SELF_INVITE", "That's your own email.");
  const { members, invites } = await listMembers(sub, id);
  if (members.some((m) => canonicalEmail(m.email) === canonicalEmail(lower))) throw new HttpError(409, "ALREADY_MEMBER", "This person is already in the workspace.");
  const seats = members.filter((m) => m.role !== "owner").length + invites.filter((i) => canonicalEmail(i.email) !== canonicalEmail(lower)).length;
  if (seats >= limit) throw new HttpError(403, "MEMBER_LIMIT", `Your plan includes ${limit} collaborators per workspace.`);
  // A new invite to the same email replaces the old one.
  for (const old of invites.filter((i) => canonicalEmail(i.email) === canonicalEmail(lower))) await revokeInvite(sub, id, old.inviteId);

  const token = randomBytes(24).toString("base64url");
  const tokenHash = hashToken(token);
  const inviteId = newId();
  const expiresAt = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();
  await ddb.send(
    new TransactWriteCommand({
      TransactItems: [
        { Put: { TableName: env.tableName, Item: { PK: `WORKSPACE#${id}`, SK: `INVITE#${inviteId}`, type: "WORKSPACE_INVITE", email: lower, tokenHash, invitedBy: sub, createdAt: nowIso(), expiresAt, ttl: ttlIn(INVITE_DAYS * 86400) } } },
        { Put: { TableName: env.tableName, Item: { PK: `WSINVITE#${tokenHash}`, SK: "INVITE", workspaceId: id, inviteId, email: lower, expiresAt, ttl: ttlIn(INVITE_DAYS * 86400) } } },
      ],
    }),
  );
  return { inviteId, token, expiresAt, workspaceName: ws.name, ownerName: owner?.name || owner?.email.split("@")[0] || "A Codaq user" };
}

export async function revokeInvite(sub: string, id: string, inviteId: string) {
  await ownedWorkspace(sub, id);
  const inv = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `WORKSPACE#${id}`, SK: `INVITE#${inviteId}` } }))).Item;
  if (!inv) return;
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `WSINVITE#${inv.tokenHash}`, SK: "INVITE" } }));
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `WORKSPACE#${id}`, SK: `INVITE#${inviteId}` } }));
}

async function inviteFor(token: string) {
  const inv = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `WSINVITE#${hashToken(token)}`, SK: "INVITE" }, ConsistentRead: true }))).Item;
  if (!inv || String(inv.expiresAt) < nowIso()) throw new HttpError(404, "INVITE_NOT_FOUND", "This invitation has expired or was withdrawn.");
  const ws = await getWorkspace(String(inv.workspaceId));
  if (!ws) throw new HttpError(404, "INVITE_NOT_FOUND", "This workspace no longer exists.");
  return { inv, ws };
}

export async function previewInvite(token: string) {
  const { inv, ws } = await inviteFor(token);
  const owner = await getProfile(ws.ownerSub);
  return { workspaceName: ws.name, ownerName: owner?.name || owner?.email.split("@")[0] || "", email: String(inv.email), expiresAt: String(inv.expiresAt) };
}

/** Accepting needs the account registered to the invited email: an invite link alone isn't enough. */
export async function acceptInvite(sub: string, token: string) {
  const { inv, ws } = await inviteFor(token);
  const me = await getProfile(sub);
  if (!me) throw new HttpError(404, "PROFILE_NOT_FOUND");
  if (canonicalEmail(me.email) !== canonicalEmail(String(inv.email))) {
    throw new HttpError(403, "INVITE_EMAIL_MISMATCH", `This invitation is for ${String(inv.email)}. Sign in with that email to accept it.`);
  }
  if (ws.ownerSub === sub) throw new HttpError(400, "OWN_WORKSPACE", "You already own this workspace.");
  if (!(await ownerAllowsMembers(ws.ownerSub))) throw new HttpError(403, "INVITE_UNAVAILABLE", "This workspace can't take collaborators right now.");
  await ddb.send(
    new TransactWriteCommand({
      TransactItems: [
        { Put: { TableName: env.tableName, Item: { ...memberKey(ws.workspaceId, sub), type: "WORKSPACE_MEMBER", sub, email: me.email, role: "editor", joinedAt: nowIso(), GSI1PK: `USER#${sub}`, GSI1SK: `WSMEMBER#${ws.workspaceId}` } } },
        { Delete: { TableName: env.tableName, Key: { PK: `WSINVITE#${inv.tokenHash ?? hashToken(token)}`, SK: "INVITE" } } },
        { Delete: { TableName: env.tableName, Key: { PK: `WORKSPACE#${ws.workspaceId}`, SK: `INVITE#${inv.inviteId}` } } },
      ],
    }),
  );
  return { workspaceId: ws.workspaceId, name: ws.name };
}

/** The owner removes a collaborator, or a collaborator leaves. The owner can't be removed. */
export async function removeMember(sub: string, id: string, memberSub: string) {
  const ws = await getWorkspace(id);
  if (!ws) throw new HttpError(404, "WORKSPACE_NOT_FOUND");
  if (memberSub === ws.ownerSub) throw new HttpError(400, "OWNER", "The owner can't leave their own workspace. Delete it instead.");
  if (sub !== ws.ownerSub && sub !== memberSub) throw new HttpError(404, "WORKSPACE_NOT_FOUND");
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: memberKey(id, memberSub) }));
}

/** Account purge: the account's own workspaces, its memberships elsewhere, and their invites. */
export async function purgeWorkspacesOf(sub: string) {
  for (const w of await listWorkspaces(sub).catch(() => [])) {
    if (w.role === "owner") await deleteWorkspace(sub, w.workspaceId).catch((e) => console.warn("workspace purge failed", e));
    else await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: memberKey(w.workspaceId, sub) }));
  }
  // Memberships in workspaces whose owner no longer allows members are invisible above; remove them too.
  const rest = await queryAll({ TableName: env.tableName, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :u AND begins_with(GSI1SK, :w)", ExpressionAttributeValues: { ":u": `USER#${sub}`, ":w": "WSMEMBER#" } });
  for (const m of rest) if (m.sub === sub) await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: m.PK, SK: m.SK } }));
}
