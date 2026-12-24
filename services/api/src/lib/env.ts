// Server only: model endpoints and real prices (never shipped to clients).
import "@codaq/core/endpoints";
function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var ${name}`);
  return v;
}

/** Lazily read so unit tests can import modules without a full environment. */
export const env = {
  /** Any required variable by name (for settings used by a single module). */
  required(name: string): string {
    return required(name);
  },
  get stage() {
    return process.env.STAGE ?? "dev";
  },
  /** Shown to users in error messages. Set per stage in infra/config/stages.ts. */
  get supportEmail() {
    return process.env.SUPPORT_EMAIL ?? "support@getcodaq.com";
  },
  get publicSiteUrl() {
    return (process.env.PUBLIC_SITE_URL ?? "https://codaq.com").replace(/\/$/, "");
  },
  get tableName() {
    return required("TABLE_NAME");
  },
  get bucketName() {
    return required("BUCKET_NAME");
  },
  get appsBucketName() {
    return required("APPS_BUCKET_NAME");
  },
  get appsBaseUrl() {
    return required("APPS_BASE_URL").replace(/\/$/, "");
  },
  get userPoolId() {
    return required("USER_POOL_ID");
  },
  get userPoolClientId() {
    return required("USER_POOL_CLIENT_ID");
  },
  /** KMS key used to encrypt user deploy tokens and app environment variables. */
  get secretsKeyId() {
    return required("SECRETS_KEY_ID");
  },
  get appSecretArn() {
    return required("APP_SECRET_ARN");
  },
  get workerFunctionName() {
    return required("WORKER_FUNCTION_NAME");
  },
  get wsEndpoint() {
    return required("WS_ENDPOINT");
  },
  /** Kill switch: max raw Bedrock spend per UTC day attributable to FREE users. */
  get freeDailyRawCapMicro() {
    return Math.round(Number(process.env.FREE_DAILY_RAW_CAP_USD ?? "20") * 1_000_000);
  },
  /** Kill switch: max raw Bedrock spend per UTC day across ALL users. */
  get globalDailyRawCapMicro() {
    return Math.round(Number(process.env.GLOBAL_DAILY_RAW_CAP_USD ?? "100") * 1_000_000);
  },
  /** The most the console may raise the all-customers cap to (defaults to no raise). */
  get globalDailyRawCapCeilingMicro() {
    return Math.round(Number(process.env.GLOBAL_DAILY_RAW_CAP_CEILING_USD ?? process.env.GLOBAL_DAILY_RAW_CAP_USD ?? "100") * 1_000_000);
  },
  /** The most the console may raise the Free cap to (defaults to no raise). */
  get freeDailyRawCapCeilingMicro() {
    return Math.round(Number(process.env.FREE_DAILY_RAW_CAP_CEILING_USD ?? process.env.FREE_DAILY_RAW_CAP_USD ?? "20") * 1_000_000);
  },
  // ── Code runner ──────────────────────────────────────────────────────────
  /** The ECS cluster for workspaces and runs, or null where it isn't configured. */
  get runnerClusterOrNull(): string | null {
    return process.env.RUNNER_CLUSTER || null;
  },
  /** Browser-check Lambda, when the function may invoke it (publish render check). */
  get browserCheckFunctionOrNull(): string | null {
    return process.env.BROWSER_CHECK_FUNCTION || null;
  },
  /** Published-apps CloudFront distribution id, for cache invalidation on takedown. */
  get appsDistributionIdOrNull(): string | null {
    return process.env.APPS_DISTRIBUTION_ID || null;
  },
  get runnerCluster() {
    return required("RUNNER_CLUSTER");
  },
  /** JSON map of language → task definition ARN, e.g. {"python":"arn:…"}. */
  get runnerTaskDefinitions(): Record<"python" | "node" | "go", string> {
    return JSON.parse(required("RUNNER_TASK_DEFINITIONS"));
  },
  get runnerSubnets() {
    return required("RUNNER_SUBNETS").split(",");
  },
  get runnerSecurityGroup() {
    return required("RUNNER_SECURITY_GROUP");
  },
  get runnerLogGroup() {
    return required("RUNNER_LOG_GROUP");
  },
  get runnerProxyUrl() {
    return required("RUNNER_PROXY_URL").replace(/\/$/, "");
  },
  /** "DISABLED" under egress lockdown (isolated subnets), "ENABLED" otherwise. */
  get runnerAssignPublicIp() {
    return (process.env.RUNNER_ASSIGN_PUBLIC_IP as "ENABLED" | "DISABLED") || "ENABLED";
  },
  /**
   * HTTP(S)_PROXY / NO_PROXY container env for untrusted tasks under egress lockdown (empty
   * otherwise). Set in both cases so npm / pip / go / apt reach registries only through the proxy.
   */
  egressProxyEnv(): { name: string; value: string }[] {
    const url = process.env.RUNNER_EGRESS_PROXY;
    if (!url) return [];
    const no = process.env.RUNNER_EGRESS_NO_PROXY ?? "";
    return [
      { name: "HTTP_PROXY", value: url },
      { name: "HTTPS_PROXY", value: url },
      { name: "http_proxy", value: url },
      { name: "https_proxy", value: url },
      { name: "NO_PROXY", value: no },
      { name: "no_proxy", value: no },
      // Node's built-in fetch ignores the proxy variables unless told to (Node 22.21+); without
      // this an app's fetch() has no route out of the isolated subnets at all.
      { name: "NODE_USE_ENV_PROXY", value: "1" },
    ];
  },
  get wafIpSet() {
    const id = process.env.WAF_IPSET_ID;
    const name = process.env.WAF_IPSET_NAME;
    return id && name ? { id, name, scope: (process.env.WAF_SCOPE ?? "REGIONAL") as "REGIONAL" | "CLOUDFRONT" } : null;
  },
  /** IPv6 block list (an IPV4 IP set can't hold IPv6 addresses). */
  get wafIpSet6() {
    const id = process.env.WAF_IPSET6_ID;
    const name = process.env.WAF_IPSET6_NAME;
    return id && name ? { id, name, scope: (process.env.WAF_SCOPE ?? "REGIONAL") as "REGIONAL" | "CLOUDFRONT" } : null;
  },
  get allowedOrigins() {
    return (process.env.ALLOWED_ORIGINS ?? "http://localhost:3000").split(",").map((s) => s.trim());
  },
};

export type Capability =
  | "deepBuild"
  | "extendedThinking"
  | "imageGeneration"
  | "logoKit"
  | "guardrails"
  | "appDatabases"
  | "longTasks"
  | "supportAgent"
  | "verifiedFinish"
  | "visualEditor"
  | "figmaImport"
  | "visualHeal"
  | "componentDocs"
  | "awsDocs"
  | "safeDrafts"
  | "liveEdits"
  | "livePreview"
  | "webTools"
  | "buildBoard"
  | "phasedBuild"
  | "strictWrites"
  | "askBusinessDetails"
  | "monitoringAgent";

/** Capabilities the web app needs to know about (returned by GET /me). */
export const CLIENT_CAPABILITIES = ["visualEditor", "figmaImport", "safeDrafts", "liveEdits", "livePreview", "buildBoard", "phasedBuild", "monitoringAgent"] as const satisfies readonly Capability[];

/** Capabilities enabled on this stage (infra/config/stages.ts). Off unless explicitly listed. */
export function capability(name: Capability): boolean {
  return (process.env.CODAQ_CAPABILITIES ?? "").split(",").map((s) => s.trim()).includes(name);
}
