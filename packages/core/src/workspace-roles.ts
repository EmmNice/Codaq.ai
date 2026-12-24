/**
 * Workspace roles: who can do what in someone else's workspace. Shared by the API (which enforces
 * it) and the web and mobile apps (which only hide what a role can't use).
 *
 *   owner      everything, including deleting the workspace; pays for the plan
 *   admin      the team and the live app: invite and remove people, publish, deploy, domains,
 *              secret keys and project settings. Can't delete, can't make other admins.
 *   developer  builds: edit code, run the AI agent, run and test, push to GitHub
 *   viewer     read only: projects, preview and history. No edits, no AI.
 *
 * Accounts are never shared: each person's own plan, credits and billing stay theirs.
 */

export const WORKSPACE_ROLES = ["owner", "admin", "developer", "viewer"] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];
export type InvitableRole = Exclude<WorkspaceRole, "owner">;
export const INVITABLE_ROLES: readonly InvitableRole[] = ["admin", "developer", "viewer"];

export type WorkspacePermission =
  /** Change files, restore versions, run the AI agent and checks, run the app, push to the repository. */
  | "edit"
  /** Publish, unpublish, deploy to a connected host, custom domains. */
  | "publish"
  /** See and change the project's secret keys. */
  | "secrets"
  /** Project rules, the Codaq badge, renaming the workspace. */
  | "settings"
  /** Invite, withdraw invitations, remove people, change roles. */
  | "members"
  /** Delete projects and the workspace, move projects between workspaces. */
  | "delete";

const GRANTS: Record<WorkspaceRole, readonly WorkspacePermission[]> = {
  owner: ["edit", "publish", "secrets", "settings", "members", "delete"],
  admin: ["edit", "publish", "secrets", "settings", "members"],
  developer: ["edit"],
  viewer: [],
};

export function can(role: WorkspaceRole | undefined, permission: WorkspacePermission): boolean {
  return Boolean(role && GRANTS[role]?.includes(permission));
}

/**
 * The stored role as a known role. "editor" is the old name for developer. Anything unknown is
 * treated as viewer, so a bad record can never grant more than read access.
 */
export function normalizeRole(role: unknown): WorkspaceRole {
  if (role === "editor") return "developer";
  return (WORKSPACE_ROLES as readonly unknown[]).includes(role) ? (role as WorkspaceRole) : "viewer";
}

/** Admins and developers use a collaborator seat from the plan; viewers are free. */
export const usesSeat = (role: WorkspaceRole) => role === "admin" || role === "developer";
/** Free viewers are still capped, per workspace. */
export const MAX_VIEWERS = 50;

/** Only the owner hands out (or takes away) the admin role; admins manage developers and viewers. */
export function canAssign(actor: WorkspaceRole, target: WorkspaceRole): boolean {
  if (target === "owner") return false;
  if (actor === "owner") return true;
  return actor === "admin" && target !== "admin";
}

export const ROLE_LABELS: Record<WorkspaceRole, string> = { owner: "Owner", admin: "Admin", developer: "Developer", viewer: "Viewer" };

export const ROLE_DESCRIPTIONS: Record<WorkspaceRole, string> = {
  owner: "Everything, including deleting the workspace.",
  admin: "Manages the team, publishing, deploys, domains, secret keys and settings.",
  developer: "Edits code, uses the AI agent, runs and tests, pushes to GitHub.",
  viewer: "Can open projects, the preview and history. Can't change anything.",
};
