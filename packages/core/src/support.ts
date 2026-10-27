/**
 * Customer support tickets (bug reports, questions, billing, account issues). Customers create
 * tickets from the web app; they land in the staff console's Support inbox, where support staff
 * reply and change status. Pure definitions shared by the API, the web app and the console.
 */

export const TICKET_CATEGORIES = {
  bug: "Bug report",
  build: "A build or the AI agent",
  billing: "Billing & credits",
  account: "Account & sign-in",
  feature: "Feature request",
  other: "Something else",
} as const;
export type TicketCategory = keyof typeof TICKET_CATEGORIES;

export const TICKET_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

/** open → (staff replies) pending_customer → (customer replies) open … → resolved → closed. */
export const TICKET_STATUSES = ["open", "pending_customer", "resolved", "closed"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const SUPPORT_LIMITS = {
  subjectMin: 4,
  subjectMax: 140,
  bodyMin: 10,
  bodyMax: 8000,
  /** Abuse guard: tickets a customer may open per day. */
  ticketsPerDay: 10,
  /** Max messages kept on one ticket (customer + staff). */
  maxMessages: 100,
  /** Context the browser can attach automatically (page URL, user agent, console errors). */
  contextMax: 4000,
} as const;

/** Short, human-friendly reference shown to the customer (e.g. "#K7Q2M9"). */
export function ticketRef(id: string): string {
  return id.replace(/[^a-z0-9]/gi, "").slice(-6).toUpperCase();
}

/**
 * Who may move a ticket to which status. Customers can close their own open requests; once a
 * request is resolved or closed it's finished for them (they start a new one). Staff can reopen.
 */
export function canSetStatus(actor: "customer" | "staff", from: TicketStatus, to: TicketStatus): boolean {
  if (from === to) return false;
  if (actor === "staff") return from !== "closed" || to === "open"; // staff can reopen a closed ticket
  return to === "closed" && (from === "open" || from === "pending_customer");
}

/** Resolved and closed requests are finished: the customer can't reply to or reopen them. */
export const isFinished = (status: TicketStatus) => status === "resolved" || status === "closed";

/** Status after a new message is added. */
export function statusAfterMessage(author: "customer" | "staff", current: TicketStatus): TicketStatus {
  if (author === "staff") return current === "closed" ? "closed" : "pending_customer";
  return "open"; // a customer reply always puts the ticket back in the staff queue
}
