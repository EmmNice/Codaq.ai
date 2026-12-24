/**
 * Staff profiles: every console user has a full name (required before they can do anything else)
 * and belongs to one or more departments. The name goes into every audit entry they make, and the
 * departments decide where support tickets are routed and handed over.
 *
 *   STAFF#<sub> / PROFILE  { sub, email, fullName, title?, departments[] }  GSI2 STAFFPROFILES / <name>
 */
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { DEPARTMENTS, type Department } from "@codaq/core";
import { z } from "zod";
import { ddb, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/http.js";
import { Reason, staffAudit } from "./common.js";
import { setAuditStaff } from "../lib/audit.js";
import type { Staff } from "./rbac.js";

export interface StaffProfile {
  sub: string;
  email: string;
  fullName: string;
  title?: string;
  departments: Department[];
  /** Explicit "can send outreach" grant (on top of what their roles give). */
  outreachGrant?: boolean;
  /** Their outreach sender identity: From name and address, and the inbox replies go to. */
  outreachSender?: { name: string; email: string; replyTo: string; verified?: boolean; checkedAt?: string };
  createdAt: string;
  updatedAt: string;
}

const key = (sub: string) => ({ PK: `STAFF#${sub}`, SK: "PROFILE" });
const Departments = z.array(z.enum(DEPARTMENTS as unknown as [Department, ...Department[]])).max(DEPARTMENTS.length);

/** A real full name: at least two words, letters (any script), spaces, hyphens, apostrophes and dots. */
const FullName = z
  .string()
  .trim()
  .min(3)
  .max(80)
  .regex(/^[\p{L}][\p{L}\p{M}.'’-]*(\s+[\p{L}][\p{L}\p{M}.'’-]*)+$/u, "Enter your first and last name.");

export const ProfileBody = z.object({ fullName: FullName, title: z.string().trim().max(80).optional() });
export const DepartmentsBody = z.object({ departments: Departments.min(1, "Pick at least one department."), reason: Reason });

function view(i: Record<string, unknown>): StaffProfile {
  return {
    sub: String(i.sub),
    email: String(i.email ?? ""),
    fullName: String(i.fullName ?? ""),
    title: i.title ? String(i.title) : undefined,
    departments: (Array.isArray(i.departments) ? i.departments : []).filter((d): d is Department => (DEPARTMENTS as readonly string[]).includes(String(d))),
    ...(i.outreachGrant === true ? { outreachGrant: true } : {}),
    ...(i.outreachSender && typeof i.outreachSender === "object" ? { outreachSender: i.outreachSender as StaffProfile["outreachSender"] } : {}),
    createdAt: String(i.createdAt ?? ""),
    updatedAt: String(i.updatedAt ?? ""),
  };
}

export async function getStaffProfile(sub: string): Promise<StaffProfile | null> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: key(sub) }));
  return r.Item ? view(r.Item) : null;
}

/** At invite time: the departments the inviter chose. The name stays empty until they sign in and add it. */
export async function createPendingProfile(sub: string, email: string, departments: Department[]) {
  const iso = nowIso();
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: { ...key(sub), type: "STAFF_PROFILE", sub, email, fullName: "", departments, createdAt: iso, updatedAt: iso, GSI2PK: "STAFFPROFILES", GSI2SK: `~${email}` },
    }),
  );
}

/** The signed-in staff member sets (or corrects) their own name and job title. */
export async function updateMyProfile(staff: Staff, body: z.infer<typeof ProfileBody>): Promise<StaffProfile> {
  const iso = nowIso();
  const before = await getStaffProfile(staff.sub);
  const fullName = body.fullName.replace(/\s+/g, " ");
  const r = await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: key(staff.sub),
      UpdateExpression:
        "SET #t = :type, #sub = :sub, email = :email, fullName = :n, title = :title, departments = if_not_exists(departments, :none), createdAt = if_not_exists(createdAt, :now), updatedAt = :now, GSI2PK = :g, GSI2SK = :gsk",
      ExpressionAttributeNames: { "#t": "type", "#sub": "sub" },
      ExpressionAttributeValues: { ":type": "STAFF_PROFILE", ":sub": staff.sub, ":email": staff.email, ":n": fullName, ":title": body.title ?? "", ":none": [], ":now": iso, ":g": "STAFFPROFILES", ":gsk": fullName.toLowerCase() },
      ReturnValues: "ALL_NEW",
    }),
  );
  staff.name = fullName;
  setAuditStaff(staff);
  await staffAudit(staff, before?.fullName ? "PROFILE_UPDATE" : "PROFILE_COMPLETE", staff.email, { from: before?.fullName || null, to: fullName, title: body.title ?? null });
  return view(r.Attributes ?? {});
}

/** Staff managers put someone in departments (also themselves: a department is not a privilege). */
export async function setDepartments(staff: Staff, targetSub: string, body: z.infer<typeof DepartmentsBody>): Promise<StaffProfile> {
  const before = await getStaffProfile(targetSub);
  // Only for real staff accounts (a profile is created at invite or first sign-in).
  if (!before) throw new HttpError(404, "NOT_FOUND", "No staff member with that ID.");
  const departments = [...new Set(body.departments)];
  const r = await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: key(targetSub),
      UpdateExpression: "SET #t = :type, #sub = :sub, departments = :d, updatedAt = :now, createdAt = if_not_exists(createdAt, :now), fullName = if_not_exists(fullName, :empty), GSI2PK = :g, GSI2SK = if_not_exists(GSI2SK, :gsk)",
      ExpressionAttributeNames: { "#t": "type", "#sub": "sub" },
      ExpressionAttributeValues: { ":type": "STAFF_PROFILE", ":sub": targetSub, ":d": departments, ":now": nowIso(), ":empty": "", ":g": "STAFFPROFILES", ":gsk": `~${targetSub}` },
      ReturnValues: "ALL_NEW",
    }),
  );
  await staffAudit(staff, "STAFF_DEPARTMENTS", before?.email || targetSub, { member: before?.fullName || before?.email || targetSub, from: before?.departments ?? [], to: departments, reason: body.reason });
  return view(r.Attributes ?? {});
}

/** Everyone in the console with a completed profile: for assigning and handing over tickets. */
export async function staffDirectory(): Promise<StaffProfile[]> {
  const out: StaffProfile[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(new QueryCommand({ TableName: env.tableName, IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :g", ExpressionAttributeValues: { ":g": "STAFFPROFILES" }, ExclusiveStartKey: start }));
    out.push(...(r.Items ?? []).map(view));
    start = r.LastEvaluatedKey;
  } while (start && out.length < 1000);
  return out;
}

/** Profiles for a list of staff subs (the Staff page). */
export async function profilesFor(subs: string[]): Promise<Map<string, StaffProfile>> {
  const all = await staffDirectory();
  const want = new Set(subs);
  return new Map(all.filter((p) => want.has(p.sub)).map((p) => [p.sub, p]));
}
