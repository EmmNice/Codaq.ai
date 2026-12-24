/**
 * Runtime configuration. Two ways to provide it, so the console can be hosted anywhere:
 *   1. A /config.json file next to the build (written automatically when hosted by the CDK stack).
 *   2. NEXT_PUBLIC_* variables at build time (for Vercel, Netlify, Cloudflare Pages, …).
 * See apps/console/.env.example.
 */
export interface ConsoleConfig {
  stage: string;
  region: string;
  staffPoolId: string;
  staffClientId: string;
  adminApiUrl: string;
}

let cached: Promise<ConsoleConfig> | null = null;

export function getConfig(): Promise<ConsoleConfig> {
  cached ??= (async () => {
    if (process.env.NEXT_PUBLIC_ADMIN_API_URL) {
      return {
        stage: process.env.NEXT_PUBLIC_STAGE ?? "unknown",
        region: process.env.NEXT_PUBLIC_REGION ?? "us-east-1",
        staffPoolId: required("NEXT_PUBLIC_STAFF_POOL_ID", process.env.NEXT_PUBLIC_STAFF_POOL_ID),
        staffClientId: required("NEXT_PUBLIC_STAFF_CLIENT_ID", process.env.NEXT_PUBLIC_STAFF_CLIENT_ID),
        adminApiUrl: process.env.NEXT_PUBLIC_ADMIN_API_URL.replace(/\/$/, ""),
      };
    }
    const res = await fetch("/config.json", { cache: "no-store" });
    if (!res.ok) throw new Error("Console is not configured: provide /config.json or NEXT_PUBLIC_* variables.");
    const c = (await res.json()) as ConsoleConfig;
    return { ...c, adminApiUrl: c.adminApiUrl.replace(/\/$/, "") };
  })();
  return cached;
}

function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}
