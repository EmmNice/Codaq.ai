/**
 * Staff support inbox. Read with support:read; reply / change status, priority and assignee with
 * support:write. Staff replies email the customer (branded, Reply-To support@) when SES is enabled.
 * Internal notes are staff-only and never shown or emailed to the customer. Every write is audited.
 */
import { canSetStatus, DEPARTMENT_LABELS, DEPARTMENTS, TICKET_PRIORITIES, TICKET_STATUSES, type Department, type TicketPriority, type TicketStatus } from "@codaq/core";
import { z } from "zod";
import { emailLinks, sendEmail } from "../lib/email.js";
import { HttpError } from "../lib/http.js";
import { addMessage, addTicketEvent, getTicket, listCustomerTickets, listInbox, setTicketFields, ticketEvents } from "../lib/support.js";
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../lib/db.js";
import { capability, env } from "../lib/env.js";
import { getInvestigation } from "./support-agent.js";
import { getProfile } from "../lib/ledger.js";
import { getSubscription } from "../lib/subscriptions.js";
import { notifyStaff } from "../lib/notify.js";
import { staffDirectory } from "./staff-profile.js";
import { renderLayout, escapeHtml, paragraph, muted, button } from "@codaq/core";
import { staffAudit } from "./common.js";
import { can, type Staff } from "./rbac.js";

export const StaffReplyBody = z.object({ body: z.string().trim().min(1).max(8000), internal: z.boolean().default(false) });
export const TicketUpdateBody = z
  .object({
    status: z.enum(TICKET_STATUSES as unknown as [TicketStatus, ...TicketStatus[]]).optional(),
    priority: z.enum(TICKET_PRIORITIES as unknown as [TicketPriority, ...TicketPriority[]]).optional(),
    assignToMe: z.boolean().optional(),
    unassign: z.boolean().optional(),
    /** A supervisor (staff:manage) reassigning a case someone else holds must say why. */
    overrideReason: z.string().trim().min(5).max(500).optional(),
  })
  .refine((b) => b.status || b.priority || b.assignToMe || b.unassign, "Nothing to change");

export const TransferBody = z.object({
  department: z.enum(DEPARTMENTS as unknown as [Department, ...Department[]]),
  /** A person in that department; leave out to put it in the department's queue. */
  assigneeSub: z.string().min(1).max(128).optional(),
  note: z.string().trim().min(3, "Say why you're handing it over and what's been done.").max(2000),
});

export async function inbox(status: string | undefined, cursor?: string, channel?: string, department?: string, mine?: string, staff?: Staff) {
  return listInbox(status, cursor, channel, { department, assigneeSub: mine === "1" && staff ? staff.sub : undefined });
}

export async function ticketDetail(id: string) {
  const [t, events, investigation] = await Promise.all([getTicket(id), ticketEvents(id), capability("supportAgent") ? getInvestigation(id).catch(() => null) : Promise.resolve(null)]);
  return { ticket: t.header, messages: t.messages, events, customer: await customerCard(t.header.sub).catch(() => null), investigation, supportAgent: capability("supportAgent") };
}

/** Who the agent is talking to: the account facts a support desk needs on screen. */
async function customerCard(sub: string) {
  if (!sub || sub.startsWith("visitor:")) return null;
  const [p, subscription, projects, tickets] = await Promise.all([
    getProfile(sub),
    getSubscription(sub).catch(() => null),
    ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)", ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":p": "PROJECT#" }, Select: "COUNT" })).catch(() => null),
    listCustomerTickets(sub).catch(() => []),
  ]);
  if (!p) return null;
  const x = p as typeof p & { username?: string; firstName?: string; lastName?: string; customerId?: string; createdAt?: string; lastActiveAt?: string; country?: string };
  return {
    sub,
    name: x.name || [x.firstName, x.lastName].filter(Boolean).join(" ") || null,
    email: x.email,
    username: x.username ?? null,
    customerId: x.customerId ?? null,
    plan: x.plan,
    status: x.status,
    balanceMicro: x.balanceMicro,
    createdAt: x.createdAt ?? null,
    projects: projects?.Count ?? null,
    otherTickets: tickets.length,
    subscription: subscription ? { plan: subscription.plan, interval: subscription.interval, status: subscription.status, renews: !subscription.cancelAtPeriodEnd, periodEnd: subscription.currentPeriodEnd } : null,
  };
}

/** People who can take a ticket: everyone with a completed profile, with their departments. */
export async function assignees() {
  const all = await staffDirectory();
  return { assignees: all.filter((p) => p.fullName).map((p) => ({ sub: p.sub, name: p.fullName, email: p.email, title: p.title, departments: p.departments })), departments: DEPARTMENTS };
}

const who = (staff: Staff) => ({ byName: staff.name ?? staff.email, byEmail: staff.email });

/** Hand a ticket to another department, or to a specific person, with a note on what's been done. */
export async function transferTicket(staff: Staff, id: string, body: z.infer<typeof TransferBody>) {
  const { header } = await getTicket(id);
  // Only the person handling it (or a supervisor) hands it over; the note is the reason.
  assertCanTakeFrom(staff, header, body.note);
  let person: { sub: string; name: string; email: string } | null = null;
  if (body.assigneeSub) {
    const p = (await staffDirectory()).find((x) => x.sub === body.assigneeSub && x.fullName);
    if (!p) throw new HttpError(404, "STAFF_NOT_FOUND", "That person isn't an active staff member with a profile.");
    if (p.departments.length && !p.departments.includes(body.department)) {
      throw new HttpError(400, "NOT_IN_DEPARTMENT", `${p.fullName} isn't in ${DEPARTMENT_LABELS[body.department]}. Pick someone in that department, or hand it to the department's queue.`);
    }
    person = { sub: p.sub, name: p.fullName, email: p.email };
  }
  await setTicketFields(id, {
    department: body.department,
    assignee: person?.email ?? null,
    assigneeName: person?.name ?? null,
    assigneeSub: person?.sub ?? null,
    // A handed-over ticket needs action from the new owner.
    status: header.status === "resolved" || header.status === "closed" ? undefined : "open",
  });
  const fromLabel = `${DEPARTMENT_LABELS[header.department]}${header.assigneeName ? ` (${header.assigneeName})` : ""}`;
  const toLabel = `${DEPARTMENT_LABELS[body.department]}${person ? ` (${person.name})` : ""}`;
  await addTicketEvent(id, { kind: "transferred", ...who(staff), from: fromLabel, to: toLabel, note: body.note });
  // Also in the thread as an internal note, so whoever opens it sees the handover first.
  await addMessage({ id, author: "staff", authorName: staff.name ?? "Codaq Support", body: `Handed over to ${toLabel}.\n\n${body.note}`, internal: true });
  await staffAudit(staff, "SUPPORT_TRANSFER", id, { ref: header.ref, from: fromLabel, to: toLabel, note: body.note });
  if (person) {
    const links = emailLinks();
    await sendEmail({
      to: person.email,
      category: "support",
      content: {
        subject: `Ticket #${header.ref} handed to you: ${header.subject}`,
        html: renderLayout({
          preheader: `${staff.name ?? staff.email} handed you a support ticket.`,
          heading: `Ticket #${header.ref} is yours`,
          links,
          contentHtml: [paragraph(`${escapeHtml(staff.name ?? staff.email)} handed you <strong>${escapeHtml(header.subject)}</strong>.`), paragraph(escapeHtml(body.note).replace(/\n/g, "<br/>")), muted("Open it in the Codaq console's Support inbox.")].join("\n"),
        }),
        text: `${staff.name ?? staff.email} handed you ticket #${header.ref}: ${header.subject}\n\n${body.note}\n\nOpen it in the Codaq console's Support inbox.`,
      },
    }).catch(() => undefined);
  }
  await notifyStaff(`Codaq support: #${header.ref} handed to ${toLabel}`, `${staff.name ?? staff.email} handed over "${header.subject}" from ${fromLabel} to ${toLabel}.\n\n${body.note}`).catch(() => undefined);
  return ticketDetail(id);
}

export async function staffReply(staff: Staff, id: string, body: z.infer<typeof StaffReplyBody>) {
  // Customers see "Ada from Codaq Support"; internal notes carry the full name.
  const first = (staff.name ?? "").split(" ")[0];
  const authorName = body.internal ? (staff.name ?? "Codaq Support") : first ? `${first} from Codaq Support` : "Codaq Support";
  // Only the person who has taken the case talks to the customer (one owner per conversation).
  // Internal notes stay open to colleagues, since the customer never sees them.
  if (!body.internal) {
    const { header: current } = await getTicket(id);
    // A finished case stays finished: reopen it first if the customer really needs another answer.
    if (current.status === "resolved" || current.status === "closed") {
      throw new HttpError(409, "TICKET_FINISHED", `This case is ${current.status}. Reopen it before replying to the customer.`);
    }
    const mine = current.assigneeSub ? current.assigneeSub === staff.sub : Boolean(current.assignee) && current.assignee === staff.email;
    if (!mine) {
      throw new HttpError(
        403,
        "TAKE_CASE_FIRST",
        current.assigneeName || current.assignee ? `${current.assigneeName ?? current.assignee} is handling this. Take it over first if you need to reply.` : "Take the case first, then reply to the customer.",
      );
    }
  }
  const header = await addMessage({ id, author: "staff", authorName, body: body.body, internal: body.internal });
  await staffAudit(staff, body.internal ? "SUPPORT_NOTE" : "SUPPORT_REPLY", id, { ref: header.ref, chars: body.body.length });
  // Live chats are answered on screen in real time; other requests also get an email.
  if (!body.internal && header.channel !== "live") {
    const links = emailLinks();
    const html = renderLayout({
      preheader: `New reply on your request #${header.ref}`,
      heading: `Re: ${header.subject}`,
      links,
      contentHtml: [
        paragraph(escapeHtml(body.body).replace(/\n/g, "<br/>")),
        button(`${links.appUrl}/support`, "View your request"),
        muted(`Reference #${header.ref}. Reply in the Codaq app or to this email.`),
      ].join("\n"),
    });
    await sendEmail({
      to: header.email,
      category: "support",
      content: { subject: `Re: ${header.subject} [#${header.ref}]`, html, text: `${body.body}\n\nView your request: ${links.appUrl}/support\nReference #${header.ref}` },
    }).catch(() => undefined);
  }
  return ticketDetail(id);
}

/** Whether this staff member holds the case. */
const holds = (staff: Staff, t: { assigneeSub?: string; assignee?: string }) => (t.assigneeSub ? t.assigneeSub === staff.sub : Boolean(t.assignee) && t.assignee === staff.email);

/**
 * A case someone else is handling stays theirs until they release or hand it over. Only a
 * supervisor (staff management) can take it from them, with a reason, and it's recorded.
 */
function assertCanTakeFrom(staff: Staff, t: { assigneeSub?: string; assignee?: string; assigneeName?: string }, overrideReason?: string) {
  if (!(t.assigneeSub || t.assignee) || holds(staff, t)) return null;
  const who = t.assigneeName ?? t.assignee;
  if (!can(staff, "staff:manage")) throw new HttpError(409, "CASE_HELD", `${who} is handling this case. Ask them to release it or hand it to you.`);
  if (!overrideReason) throw new HttpError(400, "REASON_REQUIRED", `${who} is handling this case. Give a reason to reassign it as a supervisor.`);
  return who;
}

export async function updateTicket(staff: Staff, id: string, body: z.infer<typeof TicketUpdateBody>) {
  const { header } = await getTicket(id);
  const overriddenFrom = body.assignToMe || body.unassign ? assertCanTakeFrom(staff, header, body.overrideReason) : null;
  if (body.status && !canSetStatus("staff", header.status, body.status)) {
    throw new HttpError(409, "INVALID_STATUS", `Can't move a ${header.status} ticket to ${body.status}.`);
  }
  await setTicketFields(id, {
    status: body.status,
    priority: body.priority,
    ...(body.assignToMe ? { assignee: staff.email, assigneeName: staff.name ?? null, assigneeSub: staff.sub } : body.unassign ? { assignee: null } : {}),
  });
  if (body.assignToMe) {
    const from = header.assigneeName ?? header.assignee;
    await addTicketEvent(id, { kind: "assigned", ...who(staff), from: from ?? "nobody", to: staff.name ?? staff.email, ...(overriddenFrom ? { note: `Supervisor reassigned it from ${overriddenFrom}: ${body.overrideReason}` } : {}) });
  }
  if (body.unassign) await addTicketEvent(id, { kind: "unassigned", ...who(staff), from: header.assigneeName ?? header.assignee ?? "nobody", ...(overriddenFrom ? { note: `Supervisor released it: ${body.overrideReason}` } : {}) });
  if (body.status && body.status !== header.status) await addTicketEvent(id, { kind: "status", ...who(staff), from: header.status, to: body.status });
  if (body.priority && body.priority !== header.priority) await addTicketEvent(id, { kind: "priority", ...who(staff), from: header.priority, to: body.priority });
  await staffAudit(staff, "SUPPORT_UPDATE", id, { ref: header.ref, from: { status: header.status, priority: header.priority, assignee: header.assignee ?? null }, change: body });
  return ticketDetail(id);
}
