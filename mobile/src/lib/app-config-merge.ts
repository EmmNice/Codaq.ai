import type { AppConfig, PlanId } from "@codaq/core";

/** Pure helpers for lib/app-config.ts (no React Native imports, so they run anywhere). */
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const httpsUrl = (v: unknown) => (typeof v === "string" && /^https:\/\/[^\s/]+/.test(v) ? v.replace(/\/$/, "") : undefined);

/**
 * Keeps only well-formed fields from the server, so a bad or partial response can never break
 * the app: wrong types fall back to the bundled value, unknown fields are ignored.
 */
export function mergeAppConfig(base: AppConfig, raw: unknown): AppConfig {
  if (!isObj(raw) || raw.schema !== 1) return base;
  const out: AppConfig = { ...base };
  if (isObj(raw.plans)) {
    const plans = { ...base.plans };
    for (const [id, p] of Object.entries(raw.plans)) {
      if (isObj(p) && typeof p.name === "string" && Array.isArray(p.features) && typeof p.priceMicro === "number" && isObj(p.limits)) plans[id as PlanId] = { ...(base.plans[id as PlanId] ?? {}), ...(p as object) } as AppConfig["plans"][PlanId];
    }
    out.plans = plans;
  }
  const planIds = (v: unknown) => (Array.isArray(v) ? (v.filter((x) => typeof x === "string" && x in out.plans) as PlanId[]) : undefined);
  out.planOrder = planIds(raw.planOrder) ?? base.planOrder;
  out.paidPlans = planIds(raw.paidPlans) ?? base.paidPlans;
  if (isObj(raw.providers)) {
    const pick = <T extends Record<string, unknown>>(src: unknown, fallback: T): T => {
      if (!isObj(src)) return fallback;
      const valid = Object.entries(src).filter(([, p]) => isObj(p) && typeof p.label === "string" && typeof p.summary === "string" && httpsUrl(p.tokenUrl));
      return valid.length ? (Object.fromEntries(valid.map(([k, p]) => [k, { connect: "token", ...(p as object) }])) as T) : fallback;
    };
    out.providers = { git: pick(raw.providers.git, base.providers.git), hosting: pick(raw.providers.hosting, base.providers.hosting) };
  }
  if (typeof raw.termsVersion === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.termsVersion)) out.termsVersion = raw.termsVersion;
  if (isObj(raw.importLimits) && ["maxFiles", "maxFileBytes", "maxProjectBytes", "maxArchiveBytes"].every((k) => typeof (raw.importLimits as Record<string, unknown>)[k] === "number")) out.importLimits = raw.importLimits as AppConfig["importLimits"];
  if (isObj(raw.username) && typeof raw.username.pattern === "string" && typeof raw.username.rule === "string") {
    try {
      new RegExp(raw.username.pattern);
      out.username = raw.username as AppConfig["username"];
    } catch {
      /* keep bundled */
    }
  }
  if (isObj(raw.features)) out.features = { ...base.features, ...Object.fromEntries(Object.entries(raw.features).filter(([, v]) => typeof v === "boolean")) };
  if (typeof raw.maintenanceMessage === "string" && raw.maintenanceMessage.length <= 300) out.maintenanceMessage = raw.maintenanceMessage;
  if (typeof raw.supportEmail === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.supportEmail)) out.supportEmail = raw.supportEmail;
  if (isObj(raw.mobile)) {
    const minVersion = typeof raw.mobile.minVersion === "string" && /^\d+(\.\d+){0,2}$/.test(raw.mobile.minVersion) ? raw.mobile.minVersion : base.mobile.minVersion;
    out.mobile = { minVersion, gitSignIn: raw.mobile.gitSignIn === true };
  }
  return out;
}

/** a < b for dotted versions ("0.1.0" < "0.2"). */
export function versionLess(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}
