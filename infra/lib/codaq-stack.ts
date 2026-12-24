import * as fs from "node:fs";
import * as path from "node:path";
import {
  Aspects,
  CfnCondition,
  Fn,
  Aws,
  CfnOutput,
  Duration,
  Stack,
  Tags,
  type StackProps,
  aws_cloudfront as cloudfront,
  aws_cloudwatch as cw,
  aws_cloudwatch_actions as cwActions,
  aws_events as events,
  aws_events_targets as targets,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_logs as logs,
  aws_s3 as s3,
  aws_sns as sns,
} from "aws-cdk-lib";
import type { Construct } from "constructs";
import type { StageConfig } from "../config/stages.js";
import { AdminApi } from "./constructs/admin-api.js";
import { AgentWorkspace } from "./constructs/agent-workspace.js";
import { CodeRunner } from "./constructs/code-runner.js";
import { Regression, regressionFunctionName } from "./constructs/regression.js";
import { Outreach } from "./constructs/outreach.js";
import { CustomerAuth } from "./constructs/customer-auth.js";
import { Backups } from "./constructs/backups.js";
import { MediaStack } from "./constructs/media-stack.js";
import { Monitoring } from "./constructs/monitoring.js";
import { JobAlarms } from "./constructs/job-alarms.js";
import { Data } from "./constructs/data.js";
import { SesEmail } from "./constructs/email.js";
import { BEDROCK_MODELS, PlatformApi } from "./constructs/platform-api.js";
import { PublishedApps } from "./constructs/published-apps.js";
import { StaffAuth } from "./constructs/staff-auth.js";
import { StaticSite } from "./constructs/static-site.js";
import { EdgeWaf } from "./constructs/edge-waf.js";
import { grantDeletion, REPO_ROOT, resourceName, ServiceFunction, bedrockRegionOf, bedrockProfileRegionOf } from "./shared.js";

export interface CodaqStackProps extends StackProps {
  config: StageConfig;
}

/**
 * One Codaq environment (dev or prod).
 *
 *   Customers ─► Web (CloudFront) ─► Platform API (HTTP + WebSocket) ─► DynamoDB / S3 / Bedrock
 *   Staff     ─► Console (anywhere) ─► Admin API (staff pool only)  ─┘
 *   Visitors  ─► Published apps CDN (separate origin)
 */
export class CodaqStack extends Stack {
  constructor(scope: Construct, id: string, props: CodaqStackProps) {
    super(scope, id, props);
    const { config } = props;
    Tags.of(this).add("project", "codaq");
    Tags.of(this).add("stage", config.stage);

    const data = new Data(this, "Data", config);
    // AWS Backup: table, project files (versioned on prod) and app databases, copied to us-west-2.
    new Backups(this, "Backups", { config, table: data.table, buckets: config.retainData ? [data.projectsBucket] : [] });
    const customers = new CustomerAuth(this, "Customers", { config, table: data.table, appSecret: data.appSecret });
    const staff = new StaffAuth(this, "Staff", config);
    // CloudFront-scope web ACLs live in us-east-1, where every Codaq stack is deployed.
    const edgeWaf = config.enableWaf ? new EdgeWaf(this, "EdgeWaf", config) : null;
    const apps = new PublishedApps(this, "PublishedApps", config, { webAclId: edgeWaf?.arn });

    // The web app's CSP must also allow what the sandboxed preview loads (srcdoc iframes
    // inherit the parent's CSP): esm.sh packages and the Tailwind CDN. Monaco loads from jsDelivr.
    const web = new StaticSite(this, "Web", {
      config,
      webAclId: edgeWaf?.arn,
      siteName: "web",
      contentSecurityPolicy: [
        "default-src 'self'",
        // challenges.cloudflare.com: the optional Turnstile check on high-risk sign-ups.
        "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://esm.sh https://cdn.tailwindcss.com https://challenges.cloudflare.com data: blob:",
        "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://esm.sh https://fonts.googleapis.com",
        "font-src 'self' data: https://cdn.jsdelivr.net https://fonts.gstatic.com",
        "img-src 'self' data: blob: https:",
        "connect-src 'self' https: wss:",
        "worker-src 'self' blob: https://cdn.jsdelivr.net",
        "frame-src 'self' data: blob: https://*.lambda-url.us-east-1.on.aws https://challenges.cloudflare.com",
        "frame-ancestors 'self'",
        "form-action 'self'",
        "base-uri 'self'",
        "object-src 'none'",
      ].join("; "),
    });

    const console_ = config.hostConsole
      ? new StaticSite(this, "Console", {
          config,
          webAclId: edgeWaf?.arn,
          siteName: "console",
          pages: sitePages(path.join(REPO_ROOT, "apps/console/out")),
          frameOption: cloudfront.HeadersFrameOption.DENY,
          contentSecurityPolicy: [
            "default-src 'self'",
            // Inline scripts: each page also carries a <meta> CSP with the hashes of its own inline
            // scripts (apps/console/scripts/csp-hashes.mjs), which is the policy that actually decides.
            "script-src 'self' 'unsafe-inline'",
            "style-src 'self' 'unsafe-inline'",
            "font-src 'self' data:",
            "img-src 'self' data:",
            // The admin API is served from the console's own address (/v1/*), so only sign-in leaves it.
            `connect-src 'self' https://cognito-idp.${Aws.REGION}.amazonaws.com`,
            "frame-ancestors 'none'",
            "form-action 'self'",
            "base-uri 'self'",
            "object-src 'none'",
          ].join("; "),
        })
      : null;

    const platform = new PlatformApi(this, "Platform", {
      config,
      table: data.table,
      projectsBucket: data.projectsBucket,
      appsBucket: apps.bucket,
      appsBaseUrl: apps.baseUrl,
      appsDistributionId: apps.distributionId,
      appSecret: data.appSecret,
      userSecretsKey: data.userSecretsKey,
      userPool: customers.userPool,
      webClient: customers.webClient,
      wafEnvironment: customers.wafEnvironment,
      wafPolicy: customers.wafPolicy,
      allowedOrigins: [web.url, ...config.extraPlatformOrigins],
    });

    // Transactional email (SES). Sending stays disabled until the domain's DNS is verified.
    const email = new SesEmail(this, "Email", { config });
    // Customer announcements (plan changes) go out from their own function, page by page.
    const broadcastName = resourceName(config, "broadcast");
    const broadcast = new ServiceFunction(this, "Broadcast", { config, table: data.table, entry: "jobs/broadcast.ts", handler: "main", timeout: Duration.minutes(15) });
    const f = platform.functions;
    for (const fn of [f.worker, f.app, f.support, f.assistant, f.billing, f.webhook, f.renewals, f.export, f.recap, broadcast, ...customers.emailTriggers]) {
      email.grantSend(fn);
      for (const [k, v] of Object.entries(email.env(config))) fn.addEnvironment(k, v);
      // Logo and other email assets are served by the web app (until the custom domain is live).
      fn.addEnvironment("EMAIL_ASSETS_URL", web.url);
    }

    const runner = new CodeRunner(this, "Runner", {
      config,
      table: data.table,
      projectsBucket: data.projectsBucket,
      userSecretsKey: data.userSecretsKey,
      httpApi: platform.http,
      authorizer: platform.authorizer,
      routes: platform.routes,
    });

    const alerts = new sns.Topic(this, "Alerts", { topicName: resourceName(config, "alerts") });
    // New support tickets notify on-call staff.
    // New support tickets (and assistant hand-offs) notify on-call staff.
    // Functions that record AI spend also alert at 80% / 100% of the daily caps.
    for (const fn of new Set([platform.functions.support, platform.functions.assistant, platform.functions.worker, platform.functions.sweeper, runner.functions.api, runner.functions.reaper, ...platform.securityFunctions, ...customers.securityTriggers])) {
      alerts.grantPublish(fn);
      fn.addEnvironment("ALERT_TOPIC_ARN", alerts.topicArn);
    }
    // Bug-report emails link to the ticket in the console.
    if (console_) platform.functions.support.addEnvironment("CONSOLE_URL", console_.url);

    // Coding agent execution: workspace containers, VPC relay, and the headless-browser checker.
    const agent = new AgentWorkspace(this, "Agent", {
      config,
      table: data.table,
      projectsBucket: data.projectsBucket,
      vpc: runner.vpc,
      cluster: runner.cluster,
      egress: runner.egress,
      isolatedSubnets: runner.isolatedSubnets,
    });
    agent.grantWorker(platform.functions.worker);
    // Publish renders the built app in the browser-check Lambda before going live.
    agent.browserCheck.grantInvoke(platform.functions.publish);
    platform.functions.publish.addEnvironment("BROWSER_CHECK_FUNCTION", agent.browserCheck.functionName);
    // Attachments, published-app analytics, custom domains and the video renderer (nested stack).
    const media = new MediaStack(this, "Media", {
      config,
      table: data.table,
      projectsBucket: data.projectsBucket,
      appsBucket: apps.bucket,
      assetsBucket: platform.assets?.bucket,
      assetsBaseUrl: platform.assets?.baseUrl,
      http: platform.http,
      authorizer: platform.authorizer,
      appsHeadersPolicyId: apps.headersPolicyId,
    });
    if (media.videoRender) platform.functions.worker.addEnvironment("VIDEO_RENDER_FUNCTION", media.videoRender.functionName);
    // Realistic AI video clips (Luma Ray2 in us-west-2), written to the clip bucket then copied to the CDN.
    const worker = platform.functions.worker;
    worker.addEnvironment("CLIP_BUCKET", media.clipBucketName);
    media.grantWorker(worker);
    // Published apps report visits and errors to the extras API.
    platform.functions.publish.addEnvironment("BEACON_URL", `${platform.httpUrl}/a`);
    // The Monitoring Agent's auto-publish builds the same page (with the visitor beacon).
    platform.functions.worker.addEnvironment("BEACON_URL", `${platform.httpUrl}/a`);
    // Chat attachments are uploaded from the browser straight to S3 (presigned PUT).
    data.projectsBucket.addCorsRule({ allowedMethods: [s3.HttpMethods.PUT], allowedOrigins: [web.url, ...config.extraPlatformOrigins], allowedHeaders: ["content-type"], maxAge: 3600 });
    agent.grantStopWorkspaces(platform.functions.workerFailure);
    agent.grantStopWorkspaces(platform.functions.sweeper);
    data.projectsBucket.grantRead(platform.functions.worker);

    const admin = new AdminApi(this, "Admin", {
      config,
      table: data.table,
      staffPool: staff.userPool,
      staffClient: staff.consoleClient,
      customerPool: customers.userPool,
      // The bundled console calls the admin API through its own address (same origin, no CORS);
      // these are only for a console hosted elsewhere or run locally.
      allowedOrigins: config.consoleOrigins,
      runner,
      appsBucket: apps.bucket,
      appsBaseUrl: apps.baseUrl,
      appsDistributionId: apps.distributionId,
      appSecret: data.appSecret,
      alertTopic: alerts,
      email,
      wafEnvironment: customers.wafEnvironment,
      wafPolicy: customers.wafPolicy,
    });

    // Plan changes in the console start a broadcast; the broadcast hands itself the next page.
    const invokeBroadcast = new iam.PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [`arn:aws:lambda:${Aws.REGION}:${Aws.ACCOUNT_ID}:function:${broadcastName}`] });
    for (const fn of [admin.handler, broadcast]) {
      fn.addEnvironment("BROADCAST_FUNCTION", broadcastName);
      fn.addToRolePolicy(invokeBroadcast);
    }
    admin.handler.addEnvironment("EMAIL_ASSETS_URL", web.url);

    // Automatic regression runs of the recorded agent tasks (after deploys, on a timer, from the
    // Console). The Console starts runs by function name, like the broadcast above.
    // Inside the Media nested stack: the parent is at CloudFormation's 500-resource limit.
    new Regression(media, "Regression", { config, table: data.table, userPoolArn: customers.userPool.userPoolArn, alerts, rootStackName: this.stackName });
    admin.handler.addEnvironment("REGRESSION_FUNCTION", regressionFunctionName(config));
    // Console → Outreach: queue, worker, one-click unsubscribe, GROWTH_ADMIN group (nested, inside Media).
    const outreach = new Outreach(media, "Outreach", {
      config,
      table: data.table,
      appSecret: data.appSecret,
      staffPoolId: staff.userPool.userPoolId,
      emailEnv: email.env(config),
      siteOrigins: [web.url, ...config.extraPlatformOrigins],
      siteUrl: web.url,
    });
    outreach.grantAdmin(admin.handler, config, web.url);
    admin.handler.addToRolePolicy(new iam.PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [`arn:aws:lambda:${Aws.REGION}:${Aws.ACCOUNT_ID}:function:${regressionFunctionName(config)}`] }));
    // Connect Bachs registers <PUBLIC_API_URL>/billing/webhook.
    admin.handler.addEnvironment("PUBLIC_API_URL", platform.httpUrl);

    // Deleting projects and accounts (customer self-service and staff), including app databases.
    const deletionProps = { config, projectsBucket: data.projectsBucket, appsBucket: apps.bucket, appsDistributionId: apps.distributionId, userSecretsKey: data.userSecretsKey, userPool: customers.userPool, appSecret: data.appSecret };
    // Permanent deletion of closed accounts: hourly after the 14-day grace period, or at once
    // (invoked by the sign-up trigger) when a new account with the same email is verified.
    const purgeName = resourceName(config, "accountpurge"); // ServiceFunction names itself from its id
    const purge = new ServiceFunction(this, "AccountPurge", { config, table: data.table, entry: "jobs/account-purge.ts", handler: "main", timeout: Duration.minutes(10) });
    new events.Rule(this, "AccountPurgeSchedule", { schedule: events.Schedule.rate(Duration.hours(1)), targets: [new targets.LambdaFunction(purge, { retryAttempts: 2 })] });
    for (const fn of [platform.functions.app, admin.handler, purge]) {
      grantDeletion(fn, deletionProps);
      media.grantDomainRemoval(fn);
    }
    // The sign-up trigger only needs to start the purge. Referenced by name: a reference to the
    // function would create a dependency cycle with the user pool.
    for (const fn of customers.emailTriggers) {
      fn.addEnvironment("ACCOUNT_PURGE_FUNCTION", purgeName);
      fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [`arn:aws:lambda:${Aws.REGION}:${Aws.ACCOUNT_ID}:function:${purgeName}`] }));
    }

    // Console runs reach the project database over PrivateLink under egress lockdown.
    if (config.capabilities?.appDatabases) {
      runner.functions.api.addToRolePolicy(new iam.PolicyStatement({ actions: ["dsql:GetVpcEndpointServiceName"], resources: [`arn:aws:dsql:${Aws.REGION}:${Aws.ACCOUNT_ID}:cluster/*`] }));
    }

    // Hourly check for newer models AWS has enabled (Claude 5.5, GPT-6.x); see lib/model-access.ts.
    const modelAccess = new ServiceFunction(this, "ModelAccess", { config, table: data.table, entry: "jobs/model-access.ts", handler: "main", timeout: Duration.minutes(3) });
    // Emails staff when AWS enables (or removes) a model, or a new one starts answering.
    alerts.grantPublish(modelAccess);
    modelAccess.addEnvironment("ALERT_TOPIC_ARN", alerts.topicArn);
    modelAccess.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:InvokeModel"],
        resources: [
          ...BEDROCK_MODELS.map((m) => `arn:aws:bedrock:*::foundation-model/${m}`),
          ...BEDROCK_MODELS.map((m) => `arn:aws:bedrock:${bedrockProfileRegionOf(props.config)}:${Aws.ACCOUNT_ID}:inference-profile/us.${m}`),
          // Same models through the global profile (lib/bedrock.ts: used when a US daily quota runs out).
          ...BEDROCK_MODELS.map((m) => `arn:aws:bedrock:${bedrockProfileRegionOf(props.config)}:${Aws.ACCOUNT_ID}:inference-profile/global.${m}`),
        ],
      }),
    );
    // Discovery of models not in Codaq's list: one tiny call each, from this staff-only job. A model
    // that answers here is still not offered to anyone until staff add it to the catalog.
    modelAccess.addToRolePolicy(new iam.PolicyStatement({ actions: ["bedrock:ListFoundationModels"], resources: ["*"] }));
    modelAccess.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:InvokeModel"],
        resources: ["arn:aws:bedrock:*::foundation-model/*", `arn:aws:bedrock:${bedrockProfileRegionOf(props.config)}:${Aws.ACCOUNT_ID}:inference-profile/us.*`, `arn:aws:bedrock:${bedrockProfileRegionOf(props.config)}:${Aws.ACCOUNT_ID}:inference-profile/global.*`],
      }),
    );
    data.appSecret.grantRead(modelAccess);
    modelAccess.addEnvironment("APP_SECRET_ARN", data.appSecret.secretArn);
    new events.Rule(this, "ModelAccessSchedule", { schedule: events.Schedule.rate(Duration.hours(1)), targets: [new targets.LambdaFunction(modelAccess, { retryAttempts: 1 })] });

    web.deploy(path.join(REPO_ROOT, "apps/web/out"), {
      stage: config.stage,
      region: Aws.REGION,
      userPoolId: customers.userPool.userPoolId,
      userPoolClientId: customers.webClient.userPoolClientId,
      httpApiUrl: platform.httpUrl,
      wsUrl: platform.wsUrl,
      appsUrl: apps.baseUrl,
      runnerUrl: runner.proxyUrl,
      supportEmail: config.supportEmail,
      unsubscribeUrl: outreach.unsubscribeUrl,
    });
    console_?.deploy(path.join(REPO_ROOT, "apps/console/out"), {
      stage: config.stage,
      region: Aws.REGION,
      staffPoolId: staff.userPool.userPoolId,
      staffClientId: staff.consoleClient.userPoolClientId,
      adminApiUrl: console_.url, // /v1/* on the console's own address goes to the admin API
    });
    console_?.proxyApi("/v1/*", admin.url);

    // ── Health alarms ─────────────────────────────────────────────────────────
    // Named codaq-<stage>-… so the staff console can show their state (Platform settings).
    const alarm = (id: string, metric: cw.IMetric, threshold: number, description: string) =>
      new cw.Alarm(this, id, {
        alarmName: resourceName(config, id.replace(/[A-Z]/g, (c, i) => (i ? "-" : "") + c.toLowerCase())),
        alarmDescription: description,
        metric,
        threshold,
        evaluationPeriods: 1,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      }).addAlarmAction(new cwActions.SnsAction(alerts));
    alarm("WorkerErrors", platform.functions.worker.metricErrors({ period: Duration.minutes(5) }), 5, "AI generation worker: 5+ errors in 5 minutes");
    alarm("WorkerThrottles", platform.functions.worker.metricThrottles({ period: Duration.minutes(5) }), 5, "AI generation worker throttled (Lambda concurrency)");
    alarm("AppErrors", platform.functions.app.metricErrors({ period: Duration.minutes(5) }), 10, "Customer API: 10+ errors in 5 minutes");
    // Billing, support and scheduled-job alarms (nested inside Media: no room left in this stack).
    new JobAlarms(media, "JobAlarms", { config });

    // Reserved concurrency (a setting, not a resource):
    //  - the payment webhook always has room to credit payments, however busy the AI functions are
    //    (25 at once is far above the payment provider's delivery rate; it retries anything throttled);
    //  - renewals and the sweeper run one at a time, so an overlapping schedule never double-processes;
    //  - the worker is capped at 20 at once (normal peak is about 7). It invokes itself in long chains
    //    with Lambda's recursive-loop detection off (allowRecursion), so this cap is what stops a
    //    runaway chain from fanning out across the account. Anything over it is throttled and
    //    raises WorkerThrottles.
    const reserve = (fn: lambda.IFunction, n: number) => ((fn.node.defaultChild as lambda.CfnFunction).reservedConcurrentExecutions = n);
    reserve(platform.functions.worker, 20);
    reserve(platform.functions.webhook, 25);
    reserve(platform.functions.renewals, 1);
    reserve(platform.functions.sweeper, 1);

    // Stages without alarms (lab): every alarm, in this stack and its nested stacks, is left out
    // with a false condition, so nothing referencing them has to change.
    if (config.alarms === false) {
      const offIn = new Map<Stack, CfnCondition>();
      Aspects.of(this).add({
        visit(n) {
          if (!(n instanceof cw.CfnAlarm || n instanceof cw.CfnCompositeAlarm)) return;
          const st = Stack.of(n);
          let c = offIn.get(st);
          if (!c) offIn.set(st, (c = new CfnCondition(st, "AlarmsOff", { expression: Fn.conditionEquals("alarms", "off-on-this-stage") })));
          n.cfnOptions.condition = c;
        },
      });
    }

    // Alert delivery (email + automated delivery check) and the remaining alarms.
    const workerLogs = platform.functions.worker.logGroup;
    const monitoring = new Monitoring(this, "Monitoring", {
      config,
      alerts,
      workerFailure: platform.functions.workerFailure,
      erroring: {
        Relay: agent.relay,
        BrowserCheck: agent.browserCheck,
        Publish: platform.functions.publish,
        Deploy: platform.functions.deploy,
        RunnerApi: runner.functions.api,
        RunnerReaper: runner.functions.reaper,
        Sweeper: platform.functions.sweeper,
        WorkerFailure: platform.functions.workerFailure,
      },
      // High-severity security alerts (account restrictions, malicious code, disputes, credential
      // stuffing), published as an Embedded Metric by lib/security.ts from any function. Each alert
      // is also emailed (deduplicated); this alarm is the backstop if that publish ever fails.
      metricAlarms: [{ id: "SecurityHighAlerts", metricName: "SecurityAlertsHigh", threshold: 3, description: "3+ high-severity security alerts in 5 minutes. Console > Security; runbook in docs/security/README.md." }],
      logAlarms: [
        { id: "AgentCrashes", logGroup: workerLogs, pattern: logs.FilterPattern.anyTerm("agent run crashed", "generation crashed"), description: "A generation crashed and the user saw an error." },
        { id: "SpendCapHit", logGroup: workerLogs, pattern: logs.FilterPattern.literal('"GLOBAL DAILY SPEND CAP HIT"'), description: "The global daily AI spend cap was reached; generation is paused until 00:00 UTC." },
        { id: "RunStartFailures", logGroup: runner.functions.api.logGroup, pattern: logs.FilterPattern.literal('"run start failed"'), description: "Console runs failed to start (ECS RunTask)." },
        { id: "OrphansSwept", logGroup: platform.functions.sweeper.logGroup, pattern: logs.FilterPattern.numberValue("$.settled", ">", 0), value: "$.settled", description: "The sweeper settled reservations whose worker died." },
      ],
    });

    // ── Outputs ───────────────────────────────────────────────────────────────
    const output = (key: string, value: string, description?: string) => new CfnOutput(this, key, { value, description });
    output("SiteUrl", web.url, "Customer web app");
    if (console_) output("ConsoleUrl", console_.url, "Staff console (bundled hosting)");
    output("AppsUrl", apps.baseUrl, "Published user apps");
    output("HttpApiUrl", platform.httpUrl);
    output("WsUrl", platform.wsUrl);
    output("AdminApiUrl", admin.url, "Admin API for the staff console");
    output("BillingWebhookUrl", `${platform.httpUrl}/billing/webhook`, "Bachs webhook endpoint (registered by services/api/scripts/bachs-webhook.ts)");
    output("UserPoolId", customers.userPool.userPoolId);
    output("UserPoolClientId", customers.webClient.userPoolClientId);
    output("StaffPoolId", staff.userPool.userPoolId);
    output("StaffClientId", staff.consoleClient.userPoolClientId);
    output("TableName", data.table.tableName);
    output("AppSecretArn", data.appSecret.secretArn);
    output("AlertsTopicArn", alerts.topicArn, "SNS topic for on-call alerts");
    output("AlertsDeliveryCheckQueueUrl", monitoring.deliveryCheckQueue.queueUrl, "SQS queue subscribed to alerts (automated delivery test)");
  }
}

/** The pages of a static export ("/", "/login", "/users/view", …), read from its .html files. */
function sitePages(dir: string): string[] {
  if (!fs.existsSync(dir)) throw new Error(`${dir} is missing: build the site first (npm run prebuild).`);
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) return e.name === "_next" ? [] : walk(p);
    return e.name.endsWith(".html") && e.name !== "404.html" ? [p] : [];
  });
  return walk(dir).map((f) => "/" + path.relative(dir, f).replace(/\\/g, "/").replace(/\.html$/, "")).map((p) => (p === "/index" ? "/" : p));
}
