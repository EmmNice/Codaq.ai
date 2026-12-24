/**
 * Runtime config. In AWS, CDK writes /config.json next to the static site, so one build works
 * for every stage. Locally, NEXT_PUBLIC_* env vars (or a local public/config.json) are used.
 */
export interface RuntimeConfig {
  stage: string;
  region: string;
  userPoolId: string;
  userPoolClientId: string;
  httpApiUrl: string;
  wsUrl: string;
  appsUrl?: string;
}

let cached: Promise<RuntimeConfig> | null = null;

export function getConfig(): Promise<RuntimeConfig> {
  cached ??= (async () => {
    if (process.env.NEXT_PUBLIC_HTTP_API_URL) {
      return {
        stage: process.env.NEXT_PUBLIC_STAGE ?? "local",
        region: process.env.NEXT_PUBLIC_REGION ?? "us-east-1",
        userPoolId: process.env.NEXT_PUBLIC_USER_POOL_ID!,
        userPoolClientId: process.env.NEXT_PUBLIC_USER_POOL_CLIENT_ID!,
        httpApiUrl: process.env.NEXT_PUBLIC_HTTP_API_URL!,
        wsUrl: process.env.NEXT_PUBLIC_WS_URL!,
        appsUrl: process.env.NEXT_PUBLIC_APPS_URL,
      };
    }
    const res = await fetch("/config.json", { cache: "no-store" });
    if (!res.ok) throw new Error("Codaq is not configured (missing /config.json)");
    return (await res.json()) as RuntimeConfig;
  })();
  return cached;
}
