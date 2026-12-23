/**
 * Per-environment settings. This is the ONE place to change budgets, limits, domains and
 * contacts. Nothing environment-specific is hardcoded in the stack or the services.
 *
 * Values can be overridden at deploy time with CDK context, e.g.
 *   npx cdk deploy CodaqProd -c prod=true -c alertEmails=ops@codaq.com -c consoleOrigins=https://console.codaq.com
 */
export interface StageConfig {
  /** "lab" is an isolated, opt-in stage for feature/eval work (see docs/COORDINATION.md). */
  stage: "dev" | "prod" | "lab";
  /** Public marketing site. Used for redirects and links in emails/errors. */
  publicSiteUrl: string;
  /** Shown to users in error messages ("contact …"). */
  supportEmail: string;
  /**
   * On-call recipients for CloudWatch alarms (each confirms an AWS email once).
   * Override with -c alertEmails=a@x.com,b@y.com
   */
  alertEmails: string[];
  /**
   * Default daily caps on raw AI spend (USD). Generation pauses when reached. Staff can change
   * them in the console: anyone with cap access can lower them, only owners/admins can raise them.
   */
  globalDailyRawCapUsd: number;
  freeDailyRawCapUsd: number;
  /** The most the console may raise each cap to. Going above this needs a deploy. */
  globalDailyRawCapCeilingUsd: number;
  freeDailyRawCapCeilingUsd: number;
  /** Extra origins allowed to call the platform API (e.g. local development). */
  extraPlatformOrigins: string[];
  /**
   * Origins allowed to call the Admin API. The staff console may be hosted on another
   * cloud: add its URL here. The CloudFront URL of the bundled console is always allowed.
   */
  consoleOrigins: string[];
  /** Deploy the bundled staff console to S3 + CloudFront. Turn off if hosting it elsewhere. */
  hostConsole: boolean;
  /** AWS WAF on the customer user pool (~$9/month). */
  enableWaf: boolean;
  /** Keep data when the stack is deleted, and block accidental table/pool deletion. */
  retainData: boolean;
  logRetentionDays: 14 | 30 | 90;
  /** Official email domain for SES (sender + support/security/billing/privacy reply-to aliases). */
  emailDomain: string;
  /** Turn on SES sending. Keep false until the domain's DNS (DKIM + MAIL FROM) is verified. */
  emailEnabled: boolean;
  /**
   * New agent capabilities, off by default and turned on per stage once verified on lab
   * (docs/COORDINATION.md). Read by the services from the CODAQ_CAPABILITIES variable.
   */
  capabilities: Capabilities;
  /**
   * Region the services call Amazon Bedrock from. Bedrock's daily token limit ("Cross-Model Max
   * Tokens Per Day") and per-minute limits are per account AND per Region, so a stage that calls
   * from another Region has its own limits: lab and dev testing can't use up production's.
   * Unset = the stack's Region (us-east-1).
   */
  bedrockRegion?: string;
  /** CloudWatch alarms (each one past AWS's free 10 costs $0.10 a month). Off for the lab test stack. */
  alarms?: boolean;
  /**
   * Infrastructure-enforced egress lockdown for untrusted tasks (C1): isolated subnets + an
   * allowlisting proxy + VPC endpoints. Off until verified on a stage, because it's a VPC
   * migration that breaks dependency installs if misconfigured. Enable with -c egressLockdown=true.
   */
  egressLockdown: boolean;
  /**
   * Cognito threat protection (leaked-password detection and adaptive sign-in risk, per IP and
   * device). Needs the Cognito PLUS feature plan (billed per monthly active user). "audit" only
   * records each sign-in's risk; "enforce" acts on it proportionately (see customer-auth.ts).
   * Override with -c cognitoThreatProtection=off|audit|enforce.
   */
  cognitoThreatProtection: "off" | "audit" | "enforce";
  /**
   * Abuse-prevention mode until staff save a policy in Console → Security → Policy (and when it
   * can't be read). Production starts in "monitor": rules record what they would do, so false
   * positives can be reviewed before anything is enforced. Spend limits are always enforced.
   */
  securityDefaultMode: "monitor" | "enforce";
}

export interface Capabilities {
  /** Extended thinking for the planning turn of complex builds (Claude). */
  extendedThinking: boolean;
  /** generate_image tool: text-to-image (Stability on Bedrock, us-west-2). */
  imageGeneration: boolean;
  /** create_logo tool: SVG logo / brand kit with a render-and-review loop. */
  logoKit: boolean;
  /** Bedrock Guardrails screen agent input for prompt attacks and sensitive data. */
  guardrails: boolean;
  /** provision_database tool: a real serverless Postgres (Aurora DSQL) per project. */
  appDatabases: boolean;
  /** Tasks that run out of time continue in a fresh worker with a hand-off (up to the Console's part limit). */
  longTasks: boolean;
  /** Staff console: "Investigate with AI" on support tickets (read-only account investigation + draft reply). */
  supportAgent: boolean;
  /**
   * The building agent must check its own work after its last change (build/browser/tests) and
   * review its diff before finishing; the customer is told plainly what still fails.
   */
  verifiedFinish: boolean;
  /** Web editor: click an element in the preview and edit its layout, spacing, colours and text (written back to the source). */
  visualEditor: boolean;
  /** Import a Figma frame (personal access token on the Integrations page) as React + Tailwind. */
  figmaImport: boolean;
  /** Agent checks: vision-model detection of rendering defects, healed and kept only if verified better. */
  visualHeal: boolean;
  /** component_docs tool: component-library docs from staff-allowlisted MCP servers (platform settings). */
  componentDocs: boolean;
  /** aws_docs tool: search and read the public AWS docs, offered only for apps that use the user's own AWS. */
  awsDocs: boolean;
  /** web_search (Bedrock web grounding, billed), fetch_url and package_info tools for the building agent. */
  webTools: boolean;
  /**
   * A result that fails required checks (build, runtime) while the project's last version worked is
   * kept as a recoverable draft instead of replacing it; tasks save checkpoints as they run, so an
   * interrupted task leaves its work behind.
   */
  safeDrafts: boolean;
  /** The editor stays editable while the agent works; the agent takes the edits in at its next step. */
  liveEdits: boolean;
  /** The preview updates while the agent works, whenever its latest checkpoint builds. */
  livePreview: boolean;
  /**
   * The Build Board: structured, saved build events (plan, steps, file edits, commands, tests,
   * checkpoints, approvals, summary) and steering (pause, plan edits, revert, reject a change).
   */
  buildBoard: boolean;
  /** Large requests are planned in phases (SPEC.md) and built one tested phase at a time. */
  phasedBuild: boolean;
  /**
   * Every file the agent writes is checked by the platform: placeholder code ("// rest of the code")
   * is refused, the build runs after each write with the exact errors returned, and a file that
   * keeps failing (4 attempts) is left and reported. Adds the repo_map tool.
   */
  strictWrites: boolean;
  /**
   * Before building a business's website, ask for its name, address, phone… (15-second countdown);
   * whatever isn't given becomes a visible placeholder in src/config/business.json, never invented.
   */
  askBusinessDetails: boolean;
  /** Monitoring Agent: fixes errors in published apps and emails the owner (paid plans). */
  monitoringAgent: boolean;
  /** Call Claude through Anthropic's API (key: anthropicApiKey in the app secret) instead of Bedrock. */
  anthropicApi: boolean;
  /** Router and weekly recap use Claude Haiku 5.5. */
  claudeSmallJobs: boolean;
  /** Free plan runs on Claude Haiku 5.5. */
  claudeFreePlan: boolean;
  /** Claude Agent SDK "big build" mode for Team and Codaq Max. */
  sdkBigBuild: boolean;
  /** Stronger large builds: longer memory and answers, more steps, deeper planning, richer design (docs/deep-build.md). */
  deepBuild: boolean;
}

const OFF: Capabilities = { extendedThinking: false, imageGeneration: false, logoKit: false, guardrails: false, appDatabases: false, longTasks: false, supportAgent: false, verifiedFinish: false, visualEditor: false, figmaImport: false, visualHeal: false, componentDocs: false, awsDocs: false, webTools: false, safeDrafts: false, liveEdits: false, livePreview: false, buildBoard: false, phasedBuild: false, strictWrites: false, askBusinessDetails: false, monitoringAgent: false, anthropicApi: false, claudeSmallJobs: false, claudeFreePlan: false, sdkBigBuild: false, deepBuild: false };
const ALL: Capabilities = { extendedThinking: true, imageGeneration: true, logoKit: true, guardrails: true, appDatabases: true, longTasks: true, supportAgent: true, verifiedFinish: true, visualEditor: true, figmaImport: true, visualHeal: true, componentDocs: true, awsDocs: true, webTools: true, safeDrafts: true, liveEdits: true, livePreview: true, buildBoard: true, phasedBuild: true, strictWrites: true, askBusinessDetails: true, monitoringAgent: true, anthropicApi: false, claudeSmallJobs: false, claudeFreePlan: false, sdkBigBuild: false, deepBuild: false };

export const STAGES: Record<StageConfig["stage"], StageConfig> = {
  dev: {
    stage: "dev",
    // Own Bedrock limits, separate from production (see StageConfig.bedrockRegion).
    bedrockRegion: "us-east-2",
    publicSiteUrl: "https://getcodaq.com",
    supportEmail: "support@getcodaq.com",
    // Interim on-call: the AWS identity that operates this account. Replace with the on-call list.
    alertEmails: ["monigrantour@gmail.com"],
    globalDailyRawCapUsd: 25, // dev also carries live evals; prod has its own cap
    freeDailyRawCapUsd: 3,
    globalDailyRawCapCeilingUsd: 100,
    freeDailyRawCapCeilingUsd: 20,
    extraPlatformOrigins: ["http://localhost:3000"],
    consoleOrigins: ["http://localhost:3001"],
    hostConsole: true,
    enableWaf: false,
    retainData: false,
    logRetentionDays: 14,
    // Environment-specific sending domain (SES identities are account/region-global, so dev and
    // prod must not both own getcodaq.com). Dev sends from a subdomain.
    emailDomain: "dev.getcodaq.com",
    emailEnabled: false, // flip to true once DKIM + MAIL FROM DNS records are verified
    capabilities: { ...OFF, extendedThinking: true, guardrails: true, imageGeneration: true, logoKit: true, appDatabases: true, longTasks: true, supportAgent: true, verifiedFinish: true, webTools: true, awsDocs: true, buildBoard: true, phasedBuild: true, monitoringAgent: true }, // each enabled after it was verified on lab; extendedThinking is paid plans + Claude only
    egressLockdown: true, // C1: untrusted code runs with no direct internet (verified on dev)
    cognitoThreatProtection: "audit", // logs sign-in risk without acting on it; covered by AWS Activate credits
    securityDefaultMode: "enforce",
  },
  prod: {
    stage: "prod",
    publicSiteUrl: "https://getcodaq.com",
    supportEmail: "support@getcodaq.com",
    alertEmails: ["monigrantour@gmail.com"],
    // Launch levels: a safety net against runaway cost, high enough not to stop normal use.
    // Paid usage is prepaid credit. Staff can lower either cap in the console at any time;
    // owners/admins can raise them up to the ceilings below.
    globalDailyRawCapUsd: 1000,
    freeDailyRawCapUsd: 100,
    globalDailyRawCapCeilingUsd: 10_000,
    freeDailyRawCapCeilingUsd: 2_000,
    extraPlatformOrigins: [],
    consoleOrigins: ["https://console.codaq.com"], // the staff console's domain: deploys without -c consoleOrigins keep it
    hostConsole: true,
    enableWaf: true,
    retainData: true,
    logRetentionDays: 30,
    emailDomain: "getcodaq.com",
    emailEnabled: false, // flip to true once DKIM + MAIL FROM DNS records are verified
    capabilities: { ...OFF, extendedThinking: true, guardrails: true, imageGeneration: true, logoKit: true, appDatabases: true, longTasks: true, supportAgent: true, verifiedFinish: true, webTools: true, awsDocs: true, buildBoard: true, phasedBuild: true, monitoringAgent: true }, // each enabled after it was verified on lab; extendedThinking is paid plans + Claude only
    egressLockdown: true, // C1, verified on dev (eval/egress.ts)
    cognitoThreatProtection: "enforce", // adaptive sign-in risk + leaked-password checks (PLUS tier, covered by AWS Activate credits)
    securityDefaultMode: "enforce", // acceptable-use refusals and automated throttles apply (the saved Console policy can still switch to monitor)
  },
  // Isolated stage for agent-quality/feature work and evals, so that work never redeploys
  // CodaqDev. Every resource is named codaq-lab-*; nothing is shared with
  // dev/prod. Only synthesized with -c lab=true (see infra/bin/app.ts).
  lab: {
    stage: "lab",
    // Own Bedrock limits, separate from production (see StageConfig.bedrockRegion).
    bedrockRegion: "us-east-2",
    publicSiteUrl: "https://getcodaq.com",
    supportEmail: "support@getcodaq.com",
    alertEmails: [], // experimental stage: no pager emails
    globalDailyRawCapUsd: 40,
    freeDailyRawCapUsd: 10,
    globalDailyRawCapCeilingUsd: 600, // owner-approved, to leave room for phased builds
    freeDailyRawCapCeilingUsd: 50,
    extraPlatformOrigins: ["http://localhost:3000"],
    consoleOrigins: ["http://localhost:3001"],
    hostConsole: true,
    enableWaf: false,
    retainData: false,
    logRetentionDays: 14,
    emailDomain: "lab.getcodaq.com",
    emailEnabled: false,
    capabilities: ALL,
    alarms: false,
    egressLockdown: false,
    cognitoThreatProtection: "off",
    securityDefaultMode: "monitor",
  },
};

/** Applies `-c key=value` CDK context overrides on top of the defaults above. */
export function resolveStage(stage: StageConfig["stage"], context: (key: string) => unknown): StageConfig {
  const base = STAGES[stage];
  const list = (v: unknown) =>
    typeof v === "string" && v.trim() ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
  const num = (v: unknown) => (v === undefined ? undefined : Number(v));
  return {
    ...base,
    alertEmails: list(context("alertEmails")) ?? list(context("alertEmail")) ?? base.alertEmails,
    supportEmail: (context("supportEmail") as string | undefined) ?? base.supportEmail,
    publicSiteUrl: (context("publicSiteUrl") as string | undefined) ?? base.publicSiteUrl,
    consoleOrigins: list(context("consoleOrigins")) ?? base.consoleOrigins,
    globalDailyRawCapUsd: num(context("globalDailyRawCapUsd")) ?? base.globalDailyRawCapUsd,
    freeDailyRawCapUsd: num(context("freeDailyRawCapUsd")) ?? base.freeDailyRawCapUsd,
    globalDailyRawCapCeilingUsd: num(context("globalDailyRawCapCeilingUsd")) ?? base.globalDailyRawCapCeilingUsd,
    freeDailyRawCapCeilingUsd: num(context("freeDailyRawCapCeilingUsd")) ?? base.freeDailyRawCapCeilingUsd,
    emailDomain: (context("emailDomain") as string | undefined) ?? base.emailDomain,
    // Enable sending once DNS is verified: npx cdk deploy CodaqProd -c prod=true -c emailEnabled=true
    emailEnabled: context("emailEnabled") === "true" || context("emailEnabled") === true || base.emailEnabled,
    // Enable verified capabilities on a stage, e.g. -c capabilities=imageGeneration,logoKit
    // ...and switch some off again (e.g. a before/after comparison on lab): -c capabilitiesOff=verifiedFinish
    capabilities: {
      ...(list(context("capabilities")) ? { ...base.capabilities, ...Object.fromEntries(list(context("capabilities"))!.map((k) => [k, true])) } : base.capabilities),
      ...Object.fromEntries((list(context("capabilitiesOff")) ?? []).map((k) => [k, false])),
    },
    egressLockdown: context("egressLockdown") === "true" || context("egressLockdown") === true || base.egressLockdown,
    cognitoThreatProtection: (["off", "audit", "enforce"] as const).find((m) => m === context("cognitoThreatProtection")) ?? base.cognitoThreatProtection,
  };
}
