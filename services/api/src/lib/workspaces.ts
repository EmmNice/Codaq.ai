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
 * Anything else is "not found". What a member can then do depends on their role (owner, admin,
 * developer, viewer: see @codaq/core workspace-roles). Everyone uses their own credits for AI work.
 *
 * Records (main table):
 *   WORKSPACE#<id> / META              { workspaceId, name, ownerSub }  GSI1 USER#<owner> / WORKSPACE#<id>
 *   WORKSPACE#<id> / MEMBER#<sub>      { sub, email, role }             GSI1 USER#<sub>   / WSMEMBER#<id>
 *   WORKSPACE#<id> / INVITE#<inviteId> { email, role, tokenHash, expiresAt }
 *   WORKSPACE#<id> / PROJECT#<pid>     { ownerSub, projectId }          (collaborator listing)
 *   WSINVITE#<tokenHash> / INVITE      { workspaceId, inviteId, email, role, expiresAt }
 * Older records say role "editor": that's a developer.
 */
import { createHash, randomBytes } from "node:crypto";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { can, canAssign, canonicalEmail, keys, limitsFor, MAX_VIEWERS, normalizeRole, ROLE_LABELS, usesSeat, type InvitableRole, type PlanId, type WorkspacePermission, type WorkspaceRole } from "@codaq/core";
import { batchGetAll, ddb, newId, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";
import { getProfile } from "./ledger.js";
import type { Project } from "./projects.js";

export type { WorkspaceRole } from "@codaq/core";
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

async function membership(id: string, sub: string): Promise<{ role: WorkspaceRole; email: string } | undefined> {
  const m = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: memberKey(id, sub), ConsistentRead: true }))).Item;
  return m ? { role: normalizeRole(m.role), email: String(m.email ?? "") } : undefined;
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
  // Only the real owner is "owner"; a member row can never claim it.
  return { project, ownerSub, role: member.role === "owner" ? "developer" : member.role };
}

const DENIED: Record<WorkspacePermission, string> = {
  edit: "Viewers can't change this project. Ask the owner or an admin for the Developer role.",
  publish: "Only the owner or an admin can publish, deploy or connect a domain.",
  secrets: "Only the owner or an admin can see or change secret keys.",
  settings: "Only the owner or an admin can change these settings.",
  members: "Only the owner or an admin can manage people in this workspace.",
  delete: "Only the owner can do this.",
};

export function requirePermission(role: WorkspaceRole, permission: WorkspacePermission) {
  if (!can(role, permission)) throw new HttpError(403, "ROLE_FORBIDDEN", DENIED[permission], { role, permission });
}

/** projectAccess plus a permission check: 404 if they can't open it, 403 if their role can't do this. */
export async function projectWith(callerSub: string, projectId: string, permission: WorkspacePermission): Promise<ProjectAccess> {
  const a = await projectAccess(callerSub, projectId);
  requirePermission(a.role, permission);
  return a;
}

/** The caller's role in a workspace (404 if they aren't in it, or its owner no longer allows members). */
async function workspaceRole(sub: string, id: string) {
  const ws = await getWorkspace(id);
  if (!ws) throw new HttpError(404, "WORKSPACE_NOT_FOUND");
  if (ws.ownerSub === sub) return { ws, role: "owner" as WorkspaceRole };
  const m = await membership(id, sub);
  if (!m || !(await ownerAllowsMembers(ws.ownerSub))) throw new HttpError(404, "WORKSPACE_NOT_FOUND");
  return { ws, role: m.role === "owner" ? ("developer" as WorkspaceRole) : m.role };
}

// ───────────────────────── Workspaces ─────────────────────────

export async function listWorkspaces(sub: string) {
  const memberships = await queryAll({ TableName: env.tableName, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :u AND begins_with(GSI1SK, :w)", ExpressionAttributeValues: { ":u": `USER#${sub}`, ":w": "WSMEMBER#" } });
  const mine = memberships.filter((m) => m.sub === sub).map((m) => ({ id: String(m.GSI1SK).slice("WSMEMBER#".length), role: m.role }));
  // Two batch reads in all (workspaces, then the other owners' profiles), however many workspaces.
  const rows = (await batchGetAll(env.tableName, mine.map((m) => meta(m.id)), { consistent: true })) as unknown as { workspaceId: string; name: string; ownerSub: string; createdAt: string }[];
  const byId = new Map(rows.map((w) => [w.workspaceId, w]));
  const otherOwners = [...new Set(rows.filter((w) => w.ownerSub !== sub).map((w) => w.ownerSub))];
  const owners = new Map((await batchGetAll(env.tableName, otherOwners.map((o) => keys.user(o)), { consistent: true })).map((p) => [String(p.sub), p as { name?: string; email: string; status?: string; plan: PlanId }]));
  const out: { workspaceId: string; name: string; role: WorkspaceRole; ownerName?: string; ownerSub: string; createdAt: string }[] = [];
  for (const m of mine) {
    const ws = byId.get(m.id);
    if (!ws) continue;
    const own = ws.ownerSub === sub;
    const role: WorkspaceRole = own ? "owner" : normalizeRole(m.role) === "owner" ? "developer" : normalizeRole(m.role);
    const owner = own ? null : owners.get(ws.ownerSub);
    // Collaborators only while the owner's account is open and on a plan with members.
    if (!own && !(owner && live(owner.status) && limitsFor(owner.plan).membersPerWorkspace > 0)) continue;
    out.push({ workspaceId: m.id, name: ws.name, role, ownerName: owner ? owner.name || owner.email.split("@")[0] : undefined, ownerSub: ws.ownerSub, createdAt: ws.createdAt });
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function createWorkspace(sub: string, name: string) {
  const profile = await getProfile(sub);
  if (!profile) throw new HttpError(404, "PROFILE_NOT_FOUND");
  const limit = limitsFor(profile.plan).extraWorkspaces;
  if (limit === 0) throw new HttpError(403, "PLAN_REQUIRED", "New workspaces are available on the paid plans.", { requiredPlan: "PRO" });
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
  requirePermission((await workspaceRole(sub, id)).role, "settings");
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
export async function sharedProjects(sub: string): Promise<(Project & { workspaceId: string; shared: true; role: WorkspaceRole })[]> {
  const shared = (await listWorkspaces(sub)).filter((x) => x.role !== "owner");
  // Each workspace's project pointers in parallel, then one batch read of all the projects.
  const perWs = await Promise.all(
    shared.map(async (w) => {
      const ptrs = await queryAll({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)", ExpressionAttributeValues: { ":pk": `WORKSPACE#${w.workspaceId}`, ":p": "PROJECT#" } });
      return { w, keys: ptrs.filter((p) => p.ownerSub === w.ownerSub).map((p) => keys.project(w.ownerSub, String(p.projectId))) };
    }),
  );
  const projects = await batchGetAll(env.tableName, perWs.flatMap((x) => x.keys));
  const out: (Project & { workspaceId: string; shared: true; role: WorkspaceRole })[] = [];
  for (const { w } of perWs) {
    for (const p of projects) {
      // Strict: only projects that still sit in THIS workspace and belong to its owner.
      if (p.deleted || p.workspaceId !== w.workspaceId || String(p.PK) !== `USER#${w.ownerSub}`) continue;
      out.push({ ...(p as unknown as Project), workspaceId: w.workspaceId, shared: true, role: w.role });
    }
  }
  return out;
}

// ───────────────────────── Members & invitations ─────────────────────────

export async function listMembers(sub: string, id: string) {
  const { ws, role } = await workspaceRole(sub, id);
  const items = await queryAll({ TableName: env.tableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `WORKSPACE#${id}` } });
  const members = items
    .filter((i) => String(i.SK).startsWith("MEMBER#"))
    .map((m) => ({ sub: String(m.sub), email: String(m.email), role: String(m.sub) === ws.ownerSub ? ("owner" as WorkspaceRole) : normalizeRole(m.role) === "owner" ? ("developer" as WorkspaceRole) : normalizeRole(m.role), joinedAt: String(m.joinedAt) }));
  const invites = can(role, "members")
    ? items.filter((i) => String(i.SK).startsWith("INVITE#") && String(i.expiresAt) > nowIso()).map((i) => ({ inviteId: String(i.SK).slice(7), email: String(i.email), role: inviteRole(i.role), expiresAt: String(i.expiresAt) }))
    : [];
  // Seats come from the OWNER's plan (admins and developers); viewers are free up to MAX_VIEWERS.
  const ownerPlan = (await getProfile(ws.ownerSub))?.plan ?? "FREE";
  const limits = { seats: limitsFor(ownerPlan as PlanId).membersPerWorkspace, viewers: MAX_VIEWERS };
  return { workspace: { workspaceId: id, name: ws.name, role }, members, invites, ownerSub: ws.ownerSub, limits };
}

/** Invites from before roles were added carry no role: they were for editors, i.e. developers. */
const inviteRole = (r: unknown): InvitableRole => {
  const n = r === undefined ? "developer" : normalizeRole(r);
  return n === "owner" ? "developer" : n;
};

/** Seats on the owner's plan: admins and developers (members plus pending invites). Viewers are free, up to MAX_VIEWERS. */
async function assertRoom(ws: { ownerSub: string }, list: Awaited<ReturnType<typeof listMembers>>, role: InvitableRole, exceptEmail?: string) {
  const owner = await getProfile(ws.ownerSub);
  const limit = limitsFor((owner?.plan ?? "FREE") as PlanId).membersPerWorkspace;
  if (limit === 0) throw new HttpError(403, "PLAN_REQUIRED", "Inviting people is available on the Scale plan and higher.", { requiredPlan: "SCALE" });
  const others = [...list.members.filter((m) => m.role !== "owner").map((m) => ({ email: m.email, role: m.role })), ...list.invites.map((i) => ({ email: i.email, role: i.role as WorkspaceRole }))].filter(
    (x) => !exceptEmail || canonicalEmail(x.email) !== canonicalEmail(exceptEmail),
  );
  if (usesSeat(role)) {
    if (others.filter((x) => usesSeat(x.role)).length >= limit) throw new HttpError(403, "MEMBER_LIMIT", `Your plan includes ${limit} admins and developers per workspace. Viewers are free.`);
  } else if (others.filter((x) => x.role === "viewer").length >= MAX_VIEWERS) {
    throw new HttpError(403, "VIEWER_LIMIT", `A workspace can have up to ${MAX_VIEWERS} viewers.`);
  }
  return owner;
}

export async function inviteMember(
  sub: string,
  id: string,
  email: string,
  role: InvitableRole = "developer",
): Promise<{ inviteId: string; token: string; expiresAt: string; workspaceName: string; ownerName: string; inviterName: string; role: InvitableRole }> {
  const { ws, role: actor } = await workspaceRole(sub, id);
  requirePermission(actor, "members");
  if (!canAssign(actor, role)) throw new HttpError(403, "ROLE_FORBIDDEN", "Only the owner can invite admins.");
  const lower = email.trim().toLowerCase();
  const list = await listMembers(sub, id);
  const { members, invites } = list;
  const owner = await assertRoom(ws, list, role, lower);
  const self = members.find((m) => m.sub === sub);
  if ((self && canonicalEmail(self.email) === canonicalEmail(lower)) || (sub === ws.ownerSub && owner && canonicalEmail(owner.email) === canonicalEmail(lower))) {
    throw new HttpError(400, "SELF_INVITE", "That's your own email.");
  }
  if (members.some((m) => canonicalEmail(m.email) === canonicalEmail(lower))) throw new HttpError(409, "ALREADY_MEMBER", "This person is already in the workspace.");
  // A new invite to the same email replaces the old one (an admin can't replace an admin invite).
  for (const old of invites.filter((i) => canonicalEmail(i.email) === canonicalEmail(lower))) await revokeInvite(sub, id, old.inviteId);
  const inviter = sub === ws.ownerSub ? owner : await getProfile(sub);

  const token = randomBytes(24).toString("base64url");
  const tokenHash = hashToken(token);
  const inviteId = newId();
  const expiresAt = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();
  await ddb.send(
    new TransactWriteCommand({
      TransactItems: [
        { Put: { TableName: env.tableName, Item: { PK: `WORKSPACE#${id}`, SK: `INVITE#${inviteId}`, type: "WORKSPACE_INVITE", email: lower, role, tokenHash, invitedBy: sub, createdAt: nowIso(), expiresAt, ttl: ttlIn(INVITE_DAYS * 86400) } } },
        { Put: { TableName: env.tableName, Item: { PK: `WSINVITE#${tokenHash}`, SK: "INVITE", workspaceId: id, inviteId, email: lower, role, expiresAt, ttl: ttlIn(INVITE_DAYS * 86400) } } },
      ],
    }),
  );
  const name = (p: typeof owner) => p?.name || p?.email.split("@")[0] || "A Codaq user";
  return { inviteId, token, expiresAt, workspaceName: ws.name, ownerName: name(owner), inviterName: name(inviter), role };
}

export async function revokeInvite(sub: string, id: string, inviteId: string) {
  const { role: actor } = await workspaceRole(sub, id);
  requirePermission(actor, "members");
  const inv = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `WORKSPACE#${id}`, SK: `INVITE#${inviteId}` } }))).Item;
  if (!inv) return;
  if (!canAssign(actor, inviteRole(inv.role))) throw new HttpError(403, "ROLE_FORBIDDEN", "Only the owner can withdraw an admin invitation.");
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
  return { workspaceName: ws.name, ownerName: owner?.name || owner?.email.split("@")[0] || "", email: String(inv.email), role: inviteRole(inv.role), expiresAt: String(inv.expiresAt) };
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
        { Put: { TableName: env.tableName, Item: { ...memberKey(ws.workspaceId, sub), type: "WORKSPACE_MEMBER", sub, email: me.email, role: inviteRole(inv.role), joinedAt: nowIso(), GSI1PK: `USER#${sub}`, GSI1SK: `WSMEMBER#${ws.workspaceId}` } } },
        { Delete: { TableName: env.tableName, Key: { PK: `WSINVITE#${inv.tokenHash ?? hashToken(token)}`, SK: "INVITE" } } },
        { Delete: { TableName: env.tableName, Key: { PK: `WORKSPACE#${ws.workspaceId}`, SK: `INVITE#${inv.inviteId}` } } },
      ],
    }),
  );
  return { workspaceId: ws.workspaceId, name: ws.name, role: inviteRole(inv.role) };
}

/** The owner or an admin removes someone, or a member leaves. The owner can't be removed. */
export async function removeMember(sub: string, id: string, memberSub: string) {
  const ws = await getWorkspace(id);
  if (!ws) throw new HttpError(404, "WORKSPACE_NOT_FOUND");
  if (memberSub === ws.ownerSub) throw new HttpError(400, "OWNER", "The owner can't leave their own workspace. Delete it instead.");
  if (sub !== memberSub) {
    const { role: actor } = await workspaceRole(sub, id);
    requirePermission(actor, "members");
    const target = await membership(id, memberSub);
    if (!target) return;
    if (!canAssign(actor, target.role)) throw new HttpError(403, "ROLE_FORBIDDEN", "Only the owner can remove an admin.");
  }
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: memberKey(id, memberSub) }));
}

/** Changes someone's role. Only the owner can make or unmake admins; admins manage developers and viewers. */
export async function setMemberRole(sub: string, id: string, memberSub: string, role: InvitableRole) {
  const { ws, role: actor } = await workspaceRole(sub, id);
  requirePermission(actor, "members");
  if (memberSub === ws.ownerSub) throw new HttpError(400, "OWNER", "The owner's role can't change.");
  if (memberSub === sub) throw new HttpError(400, "OWN_ROLE", "You can't change your own role.");
  const target = await membership(id, memberSub);
  if (!target) throw new HttpError(404, "MEMBER_NOT_FOUND");
  if (!canAssign(actor, target.role) || !canAssign(actor, role)) throw new HttpError(403, "ROLE_FORBIDDEN", "Only the owner can make someone an admin or change an admin's role.");
  if (target.role === role) return { role };
  if (usesSeat(role) !== usesSeat(target.role) || role === "viewer") await assertRoom(ws, await listMembers(sub, id), role, target.email);
  await ddb.send(
    new UpdateCommand({ TableName: env.tableName, Key: memberKey(id, memberSub), UpdateExpression: "SET #r = :r, roleChangedAt = :now, roleChangedBy = :by", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeNames: { "#r": "role" }, ExpressionAttributeValues: { ":r": role, ":now": nowIso(), ":by": sub } }),
  );
  return { role, label: ROLE_LABELS[role] };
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
