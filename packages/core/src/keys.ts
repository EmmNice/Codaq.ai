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
} as const;

export type AccountStatus = "ACTIVE" | "PAUSED" | "FLAGGED_FOR_FRAUD" | "SUSPENDED" | "BANNED" | "PENDING_DELETION";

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
  createdAt: string;
  updatedAt: string;
  GSI1PK: string;
  GSI1SK: string;
  GSI2PK: string;
  GSI2SK: string;
}

export type LedgerKind =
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
