import { EMAIL_TOPIC_IDS, type EmailTopic } from "./outreach.js";
/**
 * Customer notification preferences and the in-app notification center.
 *
 * Email switches live on the profile (the server decides what to send). Sound and browser
 * notifications are per device and live in the browser.
 */
export interface NotificationPrefs {
  /** Master switch for product emails (agent runs, recaps, exports). Security and billing emails always send. */
  productEmails: boolean;
  /** Email when the agent finishes a task, so you can come back and see what was built. */
  agentRunEmail: boolean;
  /** Weekly email recap of what you built and suggested next steps. */
  recapEmail: boolean;
  /**
   * Promotional email from the Codaq team (Outreach): a master switch and one per topic. Important
   * notices (account, billing, security, policy) are always sent and have no switch.
   */
  promoEmails: boolean;
  topics: Record<EmailTopic, boolean>;
}

const ALL_TOPICS_ON = Object.fromEntries(EMAIL_TOPIC_IDS.map((t) => [t, true])) as Record<EmailTopic, boolean>;
export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = { productEmails: true, agentRunEmail: true, recapEmail: true, promoEmails: true, topics: ALL_TOPICS_ON };

export function notificationPrefs(stored: (Partial<Omit<NotificationPrefs, "topics">> & { topics?: Partial<Record<string, boolean>> }) | null | undefined): NotificationPrefs {
  const s = stored ?? {};
  return {
    productEmails: s.productEmails !== false,
    agentRunEmail: s.agentRunEmail !== false,
    recapEmail: s.recapEmail !== false,
    promoEmails: s.promoEmails !== false,
    topics: Object.fromEntries(EMAIL_TOPIC_IDS.map((t) => [t, s.topics?.[t] !== false])) as Record<EmailTopic, boolean>,
  };
}

/** Promotional topics this customer has turned off (all of them when promotional email is off). */
export function topicsOff(stored: Parameters<typeof notificationPrefs>[0]): EmailTopic[] {
  const p = notificationPrefs(stored);
  return EMAIL_TOPIC_IDS.filter((t) => !p.promoEmails || !p.topics[t]);
}

/** Whether a product email of this kind may be sent. */
export function mayEmail(prefs: Partial<NotificationPrefs> | null | undefined, kind: "agentRun" | "recap" | "export"): boolean {
  const p = notificationPrefs(prefs);
  if (!p.productEmails) return kind === "export"; // an export the customer asked for is always delivered
  return kind === "agentRun" ? p.agentRunEmail : kind === "recap" ? p.recapEmail : true;
}

/**
 * What goes in the bell: payments, credit, referrals, exports, account and security notices.
 * Build progress isn't a notification (the editor and the optional email cover it); "agent_run"
 * remains only so older items still type-check, and they are no longer listed.
 */
export type NotificationKind = "payment" | "agent_run" | "export_ready" | "recap" | "system";

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  /** Path on the Codaq site to open (e.g. /workspace?p=…). */
  url?: string;
  read: boolean;
  createdAt: string;
}

/** What the activity log records (telemetry for the weekly recap). */
export type ActivityKind = "project_created" | "files_edited" | "agent_task" | "database_created" | "published" | "deployed" | "imported" | "pushed";

/** Activity is kept this long (the recap only needs a week). */
export const ACTIVITY_TTL_DAYS = 35;
/** Export download links stop working after this. */
export const EXPORT_TTL_DAYS = 7;
