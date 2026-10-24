/**
 * Customer support API (authenticated customers):
 *
 *   GET  /support/tickets                 my tickets
 *   POST /support/tickets                 open a ticket (bug report, question, billing…)
 *   GET  /support/tickets/{ticketId}      a ticket and its messages (internal staff notes hidden)
 *   POST /support/tickets/{ticketId}/messages   reply
 *   POST /support/tickets/{ticketId}/status     close / reopen
 *
 * Customers only ever see their own tickets (ownership checked on every call; another user's ticket
 * id returns 404, never 403, so ids can't be probed). New tickets notify on-call staff and send the
 * customer a branded confirmation email (when SES sending is enabled for the stage).
 */
import { bugReport, canSetStatus, supportConfirmation, SUPPORT_LIMITS, TICKET_CATEGORIES, TICKET_PRIORITIES, type TicketStatus } from "@codaq/core";
import { z } from "zod";
import { emailLinks, sendEmail } from "../lib/email.js";
import { caller, liveCaller, handler, HttpError, json, parseBody, type AuthedEvent } from "../lib/http.js";
import { getProfile } from "../lib/ledger.js";
import { notifyStaff } from "../lib/notify.js";
import { getProject } from "../lib/projects.js";
import { hit, MINUTE } from "../lib/rate.js";
import { platformConfig } from "../lib/platform-config.js";
import { addMessage, bumpDailyTicketCount, createTicket, getTicket, listCustomerTickets, setTicketFields } from "../lib/support.js";

const L = SUPPORT_LIMITS;
const CreateTicket = z.object({
  subject: z.string().trim().min(L.subjectMin).max(L.subjectMax),
  body: z.string().trim().min(L.bodyMin).max(L.bodyMax),
  category: z.enum(Object.keys(TICKET_CATEGORIES) as [keyof typeof TICKET_CATEGORIES, ...(keyof typeof TICKET_CATEGORIES)[]]),
  // Customers can flag urgency but not "urgent" (reserved for staff triage).
  priority: z.enum(["low", "normal", "high"]).default("normal"),
  projectId: z.string().max(80).optional(),
  context: z.string().max(L.contextMax).optional(),
});
const Reply = z.object({ body: z.string().trim().min(1).max(L.bodyMax) });
const SetStatus = z.object({ status: z.enum(["open", "closed"]) });

/** Customer-safe view of a ticket: no internal notes, no diagnostic context, no assignee. */
async function customerView(ticketId: string, sub: string) {
  const t = await getTicket(ticketId);
  if (t.header.sub !== sub) throw new HttpError(404, "TICKET_NOT_FOUND", "That support request doesn't exist.");
  const { assignee: _a, sub: _s, ...header } = t.header;
  return {
    ticket: header,
    messages: t.messages.filter((m) => !m.internal).map(({ context: _c, internal: _i, ...m }) => m),
  };
}

export const main = handler(async (event: AuthedEvent) => {
  const me = await liveCaller(event);
  if ((await hit("SUPPORT", me.sub, MINUTE)) > 30) throw new HttpError(429, "RATE_LIMITED", "Too many requests. Please wait a moment.");
  const ticketId = event.pathParameters?.ticketId;

  switch (event.routeKey) {
    case "GET /support/tickets":
      return json(200, { tickets: (await listCustomerTickets(me.sub)).map(({ assignee: _a, sub: _s, ...t }) => t), categories: TICKET_CATEGORIES, priorities: TICKET_PRIORITIES.filter((p) => p !== "urgent") });

    case "POST /support/tickets": {
      const body = parseBody(event, CreateTicket);
      const profile = await getProfile(me.sub);
      if (!profile) throw new HttpError(404, "PROFILE_NOT_FOUND");
      // A paused/suspended customer must still be able to contact support — only bans are blocked.
      if (profile.status === "BANNED") throw new HttpError(403, "ACCOUNT_BLOCKED", "This account is closed.");
      if (body.projectId) await getProject(me.sub, body.projectId); // must be their own project (404 otherwise)
      if ((await bumpDailyTicketCount(me.sub)) > L.ticketsPerDay) {
        throw new HttpError(429, "TOO_MANY_TICKETS", `You've opened ${L.ticketsPerDay} requests today. Reply to an existing one, or try again tomorrow.`);
      }
      const ticket = await createTicket({ sub: me.sub, email: profile.email, name: profile.name, ...body });
      await notifyStaff(
        `Codaq support: new ${TICKET_CATEGORIES[body.category].toLowerCase()} (#${ticket.ref})`,
        `${profile.email} (${profile.plan}) opened #${ticket.ref}: ${body.subject}\nPriority: ${body.priority}\nOpen it in the console: Support inbox.`,
      );
      if (body.category === "bug") {
        // Bug reports also go to the bugs inbox (address set in Platform settings).
        const { bugReportEmail } = await platformConfig();
        await sendEmail({
          to: bugReportEmail,
          category: "support",
          idempotencyKey: `bug-report-${ticket.id}`,
          content: bugReport(
            { ref: ticket.ref, subject: body.subject, body: body.body, customerEmail: profile.email, customerId: profile.customerId, plan: profile.plan, priority: body.priority, page: body.context?.match(/https?:\/\/\S+/)?.[0], consoleUrl: process.env.CONSOLE_URL ? `${process.env.CONSOLE_URL}/support?ticket=${ticket.id}` : undefined },
            emailLinks(),
          ),
        }).catch(() => undefined);
      }
      await sendEmail({
        to: profile.email,
        category: "support",
        idempotencyKey: `ticket-created-${ticket.id}`,
        content: supportConfirmation({ ticketId: ticket.ref, subject: body.subject }, emailLinks()),
      }).catch(() => undefined);
      const { assignee: _a, sub: _s, ...view } = ticket;
      return json(201, { ticket: view });
    }

    case "GET /support/tickets/{ticketId}":
      return json(200, await customerView(ticketId!, me.sub));

    case "POST /support/tickets/{ticketId}/messages": {
      const { body } = parseBody(event, Reply);
      const profile = await getProfile(me.sub);
      await addMessage({ id: ticketId!, author: "customer", authorName: profile?.name || profile?.email || "Customer", body, requireSub: me.sub });
      return json(200, await customerView(ticketId!, me.sub));
    }

    case "POST /support/tickets/{ticketId}/status": {
      const { status } = parseBody(event, SetStatus);
      const { ticket } = await customerView(ticketId!, me.sub); // ownership check
      if (!canSetStatus("customer", ticket.status, status as TicketStatus)) {
        throw new HttpError(409, "INVALID_STATUS", `This request is ${ticket.status.replace("_", " ")} and can't be set to ${status}.`);
      }
      await setTicketFields(ticketId!, { status: status as TicketStatus });
      return json(200, await customerView(ticketId!, me.sub));
    }

    default:
      throw new HttpError(404, "NOT_FOUND");
  }
});
