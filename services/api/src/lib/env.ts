function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var ${name}`);
  return v;
}

/** Lazily read so unit tests can import modules without a full environment. */
export const env = {
  get stage() {
    return process.env.STAGE ?? "dev";
  },
  /** Shown to users in error messages. Set per stage in infra/config/stages.ts. */
  get supportEmail() {
    return process.env.SUPPORT_EMAIL ?? "support@codaq.com";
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
  get wafIpSet() {
    const id = process.env.WAF_IPSET_ID;
    const name = process.env.WAF_IPSET_NAME;
    return id && name ? { id, name, scope: (process.env.WAF_SCOPE ?? "REGIONAL") as "REGIONAL" | "CLOUDFRONT" } : null;
  },
  get allowedOrigins() {
    return (process.env.ALLOWED_ORIGINS ?? "http://localhost:3000").split(",").map((s) => s.trim());
  },
};
