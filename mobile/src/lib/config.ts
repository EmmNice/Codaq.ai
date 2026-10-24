/**
 * Stage config, baked in at build time from EXPO_PUBLIC_* (see .env.example). Values are the
 * same ones the web app gets from /config.json — take them from the stack outputs:
 *   aws cloudformation describe-stacks --stack-name CodaqDev --query 'Stacks[0].Outputs'
 */
export interface MobileConfig {
  stage: string;
  region: string;
  userPoolId: string;
  userPoolClientId: string;
  httpApiUrl: string;
  wsUrl: string;
  /** Customer web site: billing, docs and anything else the app doesn't do natively. */
  siteUrl: string;
  /**
   * Show links/buttons to buy plans or credits on the web. Off by default: Apple 3.1.1/3.1.3 and
   * Google Play's Payments policy require in-app purchase for digital goods, and outside the US
   * storefronts don't allow steering to other payment methods (US: allowed on the App Store;
   * Google Play requires enrolling in its US external links / alternative billing programs).
   * Enable only for builds and storefronts where that is permitted. See mobile/README.md.
   */
  purchaseLinks: boolean;
  /** Test builds: enables /diagnostics and the "simulate connection loss" control. */
  diagnostics: boolean;
}

const env = {
  stage: process.env.EXPO_PUBLIC_STAGE,
  region: process.env.EXPO_PUBLIC_REGION,
  userPoolId: process.env.EXPO_PUBLIC_USER_POOL_ID,
  userPoolClientId: process.env.EXPO_PUBLIC_USER_POOL_CLIENT_ID,
  httpApiUrl: process.env.EXPO_PUBLIC_HTTP_API_URL,
  wsUrl: process.env.EXPO_PUBLIC_WS_URL,
  siteUrl: process.env.EXPO_PUBLIC_SITE_URL,
};

const REQUIRED = ["userPoolId", "userPoolClientId", "httpApiUrl", "wsUrl"] as const;

/** Names of required settings that are missing (shown on the sign-in screen instead of crashing). */
export const missingConfig: string[] = REQUIRED.filter((k) => !env[k]).map(
  (k) => `EXPO_PUBLIC_${k.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`,
);

export const config: MobileConfig = {
  stage: env.stage ?? "dev",
  region: env.region ?? "us-east-1",
  userPoolId: env.userPoolId ?? "",
  userPoolClientId: env.userPoolClientId ?? "",
  httpApiUrl: (env.httpApiUrl ?? "").replace(/\/$/, ""),
  wsUrl: env.wsUrl ?? "",
  siteUrl: (env.siteUrl ?? "https://codaq.ai").replace(/\/$/, ""),
  purchaseLinks: process.env.EXPO_PUBLIC_PURCHASE_LINKS === "1",
  diagnostics: process.env.EXPO_PUBLIC_DIAGNOSTICS === "1",
};
