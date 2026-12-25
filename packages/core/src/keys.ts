/**
 * DynamoDB single-table design.
 *
 * | Entity           | PK                    | SK                          | GSI1PK              | GSI1SK            |
 * |------------------|-----------------------|-----------------------------|---------------------|-------------------|
 * | User profile     | USER#<sub>            | PROFILE                     | EMAIL#<canonical>   | USER#<sub>        |
 * | Ledger entry     | USER#<sub>            | LEDGER#<iso>#<id>           | LEDGER              | <iso>             |
 * | Reservation      | USER#<sub>            | RESV#<id>                   | –                   | –                 |
 * | Project          | USER#<sub>            | PROJECT#<projectId>         | PROJECT#<projectId> | META              |
 * | Generation       | PROJECT#<projectId>   | GEN#<iso>#<id>              | –                   | –                 |
 * | Deployment       | PROJECT#<projectId>   | DEPLOY#<iso>#<id>           | SUBDOMAIN#<name>    | META              |
 * | Audit log        | AUDIT#<yyyy-mm-dd>    | <iso>#<id>                  | ACTOR#<sub>         | <iso>             |
 * | Fraud alert      | FRAUD                 | <iso>#<id>                  | USER#<sub>          | FRAUD#<iso>       |
 * | Rate counter     | RATE#<kind>#<key>     | <bucket>                    | –                   | – (TTL)           |
 * | IP history       | USER#<sub>            | IP#<ip>                     | IP#<ip>             | USER#<sub>        |
 * | Subscription     | USER#<sub>            | SUBSCRIPTION                | SUBDUE (due queue)  | SUBSCRIPTIONS     |
 * | Payment settled  | PAYMENT#<reference>   | DONE                        | –                   | – (TTL, idempotency) |
 * | Pricing          | PRICING               | MODEL#<modelId>             | –                   | –                 |
 * | Global stats     | STATS                 | GLOBAL / DAY#<yyyy-mm-dd>   | –                   | –                 |
 * | WS connection    | CONN#<connectionId>   | META                        | USER#<sub>          | CONN#<id>         |
 *
 * GSI1 (GSI1PK/GSI1SK) serves email lookup, project lookup, per-user fraud alerts, IP→users,
 * subdomain lookup and the admin ledger timeline. GSI2 (GSI2PK=PLAN#<plan>|STATUS#<status>,
 * GSI2SK=USER#<sub>) serves admin user listing by plan and status.
 */

export const keys = {
  user: (sub: string) => ({ PK: `USER#${sub}`, SK: "PROFILE" }),
  ledger: (sub: string, iso: string, id: string) => ({ PK: `USER#${sub}`, SK: `LEDGER#${iso}#${id}` }),
  reservation: (sub: string, id: string) => ({ PK: `USER#${sub}`, SK: `RESV#${id}` }),
  project: (sub: string, projectId: string) => ({ PK: `USER#${sub}`, SK: `PROJECT#${projectId}` }),
  generation: (projectId: string, iso: string, id: string) => ({ PK: `PROJECT#${projectId}`, SK: `GEN#${iso}#${id}` }),
  deployment: (projectId: string, iso: string, id: string) => ({ PK: `PROJECT#${projectId}`, SK: `DEPLOY#${iso}#${id}` }),
  audit: (iso: string, id: string) => ({ PK: `AUDIT#${iso.slice(0, 10)}`, SK: `${iso}#${id}` }),
  fraudAlert: (iso: string, id: string) => ({ PK: "FRAUD", SK: `${iso}#${id}` }),
  rate: (kind: string, key: string, bucket: number) => ({ PK: `RATE#${kind}#${key}`, SK: String(bucket) }),
  ipHistory: (sub: string, ip: string) => ({ PK: `USER#${sub}`, SK: `IP#${ip}` }),
  pricing: (modelId: string) => ({ PK: "PRICING", SK: `MODEL#${modelId}` }),
  statsGlobal: () => ({ PK: "STATS", SK: "GLOBAL" }),
  statsDay: (day: string) => ({ PK: "STATS", SK: `DAY#${day}` }),
  connection: (connectionId: string) => ({ PK: `CONN#${connectionId}`, SK: "META" }),
  /** Dual-approval credit request (Four-Eyes). One item per request, globally listed on GSI2. */
  creditRequest: (id: string) => ({ PK: `CREDITREQ#${id}`, SK: "REQUEST" }),
  /** An issued (allocated) expiring credit grant, kept under the recipient user. */
  creditGrant: (sub: string, id: string) => ({ PK: `USER#${sub}`, SK: `CREDITGRANT#${id}` }),
  /** A staff invitation record (audit/listing metadata; the Cognito temp password is the token). */
  staffInvite: (id: string) => ({ PK: `STAFFINVITE#${id}`, SK: "INVITE" }),
  /** Support ticket (header) and its messages share a partition. */
  ticket: (id: string) => ({ PK: `TICKET#${id}`, SK: "META" }),
  ticketMessage: (id: string, iso: string, msgId: string) => ({ PK: `TICKET#${id}`, SK: `MSG#${iso}#${msgId}` }),
  /** In-app notification center (newest first when queried in reverse). */
  notification: (sub: string, iso: string, id: string) => ({ PK: `USER#${sub}`, SK: `NOTIF#${iso}#${id}` }),
  /** Telemetry: one item per workspace action, under the user (GSI1 indexes it by workspace). */
  activity: (sub: string, iso: string, id: string) => ({ PK: `ACTIVITY#${sub}`, SK: `${iso}#${id}` }),
  /** Who was active on a UTC day (one tiny item per user per day), for the weekly recap fan-out. */
  activeDay: (day: string, sub: string) => ({ PK: `ACTIVEDAY#${day}`, SK: sub }),
  /** A bulk export of all the user's apps. */
  exportJob: (sub: string, id: string) => ({ PK: `USER#${sub}`, SK: `EXPORT#${id}` }),
  // ── Security / abuse prevention (lib/security.ts). Subject = "user:<sub>" | "ip:<ip>" | "net:<cidr>".
  /** Decaying risk score per subject. GSI2PK "RISK" (only while elevated) lists risky subjects. */
  riskState: (subject: string) => ({ PK: `RISK#${subject}`, SK: "STATE" }),
  /** Security events for one UTC day (GSI1PK SUBJ#<subject> lists one subject's history). TTL'd. */
  securityEvent: (iso: string, id: string) => ({ PK: `SECEVT#${iso.slice(0, 10)}`, SK: `${iso}#${id}` }),
  /** The account's current restriction (one at a time; history is in the audit log). */
  restriction: (sub: string) => ({ PK: `USER#${sub}`, SK: "RESTRICTION" }),
  /** Queue of subjects waiting for an (optional, budgeted) AI analysis. */
  aiReviewQueue: (subject: string) => ({ PK: "SECQ", SK: subject }),
  /** Staff notes on an account's security case. */
  securityNote: (sub: string, iso: string, id: string) => ({ PK: `USER#${sub}`, SK: `SECNOTE#${iso}#${id}` }),
} as const;

export type AccountStatus = "ACTIVE" | "PAUSED" | "FLAGGED_FOR_FRAUD" | "SUSPENDED" | "BANNED" | "PENDING_DELETION";

/**
 * Proportionate, temporary account limits (never a ban):
 *  - throttled: 1 task at a time and a lower prompt rate (e.g. after a prompt burst).
 *  - restricted: no new AI/compute, publishing, deploys or purchases; the customer can still sign
 *    in, view and export their work, contact support and appeal.
 */
export type RestrictionLevel = "throttled" | "restricted";

/** The restriction in force at `now`, or null when none / expired. */
export function activeRestriction(p: { restrictionLevel?: string; restrictedUntil?: string } | undefined, now = Date.now()): RestrictionLevel | null {
  if (!p?.restrictionLevel || !p.restrictedUntil) return null;
  if (Date.parse(p.restrictedUntil) <= now) return null;
  return p.restrictionLevel === "restricted" ? "restricted" : p.restrictionLevel === "throttled" ? "throttled" : null;
}

/** A deleted account is kept (signed out, unreachable) this long so support can restore it, then purged. */
export const ACCOUNT_DELETION_GRACE_DAYS = 14;

export interface UserProfile {
  PK: string;
  SK: "PROFILE";
  sub: string;
  email: string;
  canonicalEmail: string;
  name?: string;
  /** Public, immutable customer ID (cdq_…). */
  customerId?: string;
  plan: "FREE" | "PAYG" | "PRO" | "SCALE" | "TEAM";
  /** Pay-as-you-go credit bought and not yet used (plan credit is spent first). */
  purchasedMicro?: number;
  /**
   * Goes up by one each time plan credit is replaced (a renewal, a new plan, a plan ending). Holds
   * stamped with an older value settle without returning old-period plan credit.
   */
  creditEpoch?: number;
  /** The part of purchasedMicro that running tasks hold (not in the balance until they settle). */
  heldPurchasedMicro?: number;
  status: AccountStatus;
  role: "USER" | "ADMIN";
  /** Spendable balance in micro-USD. Never negative (enforced by conditional writes). */
  balanceMicro: number;
  /** Credits granted on the current plan period, for "$X / $Y" display. */
  periodCreditsMicro: number;
  lifetimeSpendMicro: number;
  lifetimeRawCostMicro: number;
  promptCount: number;
  currentPeriodEnd?: string;
  /** Email notification switches (see notifications.ts); missing = all on. */
  notificationPrefs?: Partial<import("./notifications.js").NotificationPrefs>;
  signupIp?: string;
  /** Temporary automated or staff restriction (mirrors the RESTRICTION item; see lib/security.ts). */
  restrictionLevel?: RestrictionLevel;
  /** ISO time the restriction ends (it is ignored afterwards). */
  restrictedUntil?: string;
  createdAt: string;
  updatedAt: string;
  GSI1PK: string;
  GSI1SK: string;
  GSI2PK: string;
  GSI2SK: string;
}

export type LedgerKind =
  /** A paid "Check project" scan (its real AWS cost × the diagnostics markup). */
  | "DIAGNOSTIC"
  /** Reading attached images and videos (charged when read, even if the task is then refused). */
  | "ATTACHMENT"
  /** A realistic AI video clip (Luma Ray2): real cost × the plan's markup, its own line. */
  | "VIDEO_CLIP"
  /** A charge given back (e.g. a video clip that failed after it was paid for). */
  | "USAGE_REFUND"
  /** $10 building credit earned when a referred account subscribed (never paid out). */
  | "REFERRAL_CREDIT"
  /** That credit taken back (the qualifying payment was refunded or disputed). */
  | "REFERRAL_REVOKE"
  | "SIGNUP_CREDIT"
  | "PLAN_CREDIT"
  | "USAGE"
  | "ADMIN_ADJUSTMENT"
  | "REFUND"
  | "CREDIT_ALLOCATION"
  | "CREDIT_REVOKE"
  | "CREDIT_EXPIRE"
  | "DB_USAGE"
  | "PAYG_CREDIT";
