/**
 * Staff support inbox. Read with support:read; reply / change status, priority and assignee with
 * support:write. Staff replies email the customer (branded, Reply-To support@) when SES is enabled.
 * Internal notes are staff-only and never shown or emailed to the customer. Every write is audited.
 */
import { canSetStatus, TICKET_PRIORITIES, TICKET_STATUSES, type TicketPriority, type TicketStatus } from "@codaq/core";
import { z } from "zod";
import { emailLinks, sendEmail } from "../lib/email.js";
import { HttpError } from "../lib/http.js";
import { addMessage, getTicket, listInbox, setTicketFields } from "../lib/support.js";
import { renderLayout, escapeHtml, paragraph, muted, button } from "@codaq/core";
import { staffAudit } from "./common.js";
import type { Staff } from "./rbac.js";

export const StaffReplyBody = z.object({ body: z.string().trim().min(1).max(8000), internal: z.boolean().default(false) });
export const TicketUpdateBody = z
  .object({
    status: z.enum(TICKET_STATUSES as unknown as [TicketStatus, ...TicketStatus[]]).optional(),
    priority: z.enum(TICKET_PRIORITIES as unknown as [TicketPriority, ...TicketPriority[]]).optional(),
    assignToMe: z.boolean().optional(),
    unassign: z.boolean().optional(),
  })
  .refine((b) => b.status || b.priority || b.assignToMe || b.unassign, "Nothing to change");

export async function inbox(status: string | undefined, cursor?: string, channel?: string) {
  return listInbox(status, cursor, channel);
}

export async function ticketDetail(id: string) {
  const t = await getTicket(id);
  return { ticket: t.header, messages: t.messages };
}

export async function staffReply(staff: Staff, id: string, body: z.infer<typeof StaffReplyBody>) {
  const header = await addMessage({ id, author: "staff", authorName: "Codaq Support", body: body.body, internal: body.internal });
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

export async function updateTicket(staff: Staff, id: string, body: z.infer<typeof TicketUpdateBody>) {
  const { header } = await getTicket(id);
  if (body.status && !canSetStatus("staff", header.status, body.status)) {
    throw new HttpError(409, "INVALID_STATUS", `Can't move a ${header.status} ticket to ${body.status}.`);
  }
  await setTicketFields(id, {
    status: body.status,
    priority: body.priority,
    assignee: body.assignToMe ? staff.email : body.unassign ? null : undefined,
  });
  await staffAudit(staff, "SUPPORT_UPDATE", id, { ref: header.ref, from: { status: header.status, priority: header.priority, assignee: header.assignee ?? null }, change: body });
  return ticketDetail(id);
}
