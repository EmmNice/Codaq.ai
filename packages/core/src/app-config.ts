/**
 * What GET /app-config serves (public, no sign-in). Clients that ship slowly (the mobile app goes
 * through store review) read plans, limits, providers and switches from here instead of their
 * bundled copy, so a server deploy reaches every installed app. Each client keeps its bundled
 * copy as the fallback for offline starts and older API deploys.
 */
import { GIT_PROVIDERS, HOSTING_PROVIDERS, TERMS_VERSION, type HostingProviderId, type ProviderInfo } from "./integrations-info.js";
import { MAX_IMPORT_ARCHIVE_BYTES, PROJECT_LIMITS, type GitHost } from "./import.js";
import { PLAN_LIMITS, type PlanLimits } from "./entitlements.js";
import { PAID_PLANS, PLANS, type Plan, type PlanId } from "./plans.js";
import type { Feature } from "./platform-config.js";

/**
 * Oldest mobile app version (app.json "version") the platform still supports. Raise it when an
 * API change breaks older apps: those apps then ask the customer to update from the store.
 */
export const MOBILE_MIN_VERSION = "0.1.0";

/** Usernames: 3-30 characters, lower-case letters, digits, - and _, not starting/ending with - or _. */
export const USERNAME_PATTERN = "^[a-z0-9][a-z0-9_-]{1,28}[a-z0-9]$";
export const USERNAME_RULE = "Use 3-30 letters, numbers, - or _.";

export interface AppConfig {
  /** Shape version; clients ignore fields they don't know and keep their copy for missing ones. */
  schema: 1;
  plans: Record<PlanId, Plan & { limits: PlanLimits }>;
  /** Display order of the plan cards. */
  planOrder: PlanId[];
  paidPlans: PlanId[];
  providers: { git: Record<GitHost, ProviderInfo<GitHost>>; hosting: Record<HostingProviderId, ProviderInfo<HostingProviderId>> };
  termsVersion: string;
  importLimits: { maxFiles: number; maxFileBytes: number; maxProjectBytes: number; maxArchiveBytes: number };
  username: { pattern: string; rule: string };
  /** Staff switches (console): a feature that's off shows `maintenanceMessage` instead. */
  features: Record<Feature, boolean>;
  maintenanceMessage: string;
  supportEmail: string;
  /**
   * minVersion: oldest supported app version. gitSignIn: this API finishes GitHub/GitLab sign-ins
   * started in the app (hands them back to codaq://oauth-return); older APIs don't, so the app
   * sends people to the website instead.
   */
  mobile: { minVersion: string; gitSignIn?: boolean };
}

export function buildAppConfig(input: { features: Record<Feature, boolean>; maintenanceMessage: string; supportEmail: string }): AppConfig {
  const ids = Object.keys(PLANS) as PlanId[];
  return {
    schema: 1,
    plans: Object.fromEntries(ids.map((id) => [id, { ...PLANS[id], limits: PLAN_LIMITS[id] }])) as AppConfig["plans"],
    planOrder: ["FREE", "PAYG", ...PAID_PLANS],
    paidPlans: [...PAID_PLANS],
    providers: { git: GIT_PROVIDERS, hosting: HOSTING_PROVIDERS },
    termsVersion: TERMS_VERSION,
    importLimits: { ...PROJECT_LIMITS, maxArchiveBytes: MAX_IMPORT_ARCHIVE_BYTES },
    username: { pattern: USERNAME_PATTERN, rule: USERNAME_RULE },
    features: input.features,
    maintenanceMessage: input.maintenanceMessage,
    supportEmail: input.supportEmail,
    mobile: { minVersion: MOBILE_MIN_VERSION, gitSignIn: true },
  };
}
