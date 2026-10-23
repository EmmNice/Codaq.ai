import * as path from "node:path";
import {
  Aws,
  CfnOutput,
  Duration,
  Stack,
  Tags,
  type StackProps,
  aws_cloudfront as cloudfront,
  aws_cloudwatch as cw,
  aws_cloudwatch_actions as cwActions,
  aws_sns as sns,
  aws_sns_subscriptions as subs,
} from "aws-cdk-lib";
import type { Construct } from "constructs";
import type { StageConfig } from "../config/stages.js";
import { AdminApi } from "./constructs/admin-api.js";
import { AgentWorkspace } from "./constructs/agent-workspace.js";
import { CodeRunner } from "./constructs/code-runner.js";
import { CustomerAuth } from "./constructs/customer-auth.js";
import { Data } from "./constructs/data.js";
import { SesEmail } from "./constructs/email.js";
import { PlatformApi } from "./constructs/platform-api.js";
import { PublishedApps } from "./constructs/published-apps.js";
import { StaffAuth } from "./constructs/staff-auth.js";
import { StaticSite } from "./constructs/static-site.js";
import { REPO_ROOT, resourceName } from "./shared.js";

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
    const customers = new CustomerAuth(this, "Customers", { config, table: data.table, appSecret: data.appSecret });
    const staff = new StaffAuth(this, "Staff", config);
    const apps = new PublishedApps(this, "PublishedApps", config);

    // The web app's CSP must also allow what the sandboxed preview loads (srcdoc iframes
    // inherit the parent's CSP): esm.sh packages and the Tailwind CDN. Monaco loads from jsDelivr.
    const web = new StaticSite(this, "Web", {
      config,
      siteName: "web",
      contentSecurityPolicy: [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://esm.sh https://cdn.tailwindcss.com data: blob:",
        "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://esm.sh https://fonts.googleapis.com",
        "font-src 'self' data: https://cdn.jsdelivr.net https://fonts.gstatic.com",
        "img-src 'self' data: blob: https:",
        "connect-src 'self' https: wss:",
        "worker-src 'self' blob: https://cdn.jsdelivr.net",
        "frame-src 'self' data: blob: https://*.lambda-url.us-east-1.on.aws",
        "frame-ancestors 'self'",
        "form-action 'self'",
        "base-uri 'self'",
        "object-src 'none'",
      ].join("; "),
    });

    const console_ = config.hostConsole
      ? new StaticSite(this, "Console", {
          config,
          siteName: "console",
          frameOption: cloudfront.HeadersFrameOption.DENY,
          contentSecurityPolicy: [
            "default-src 'self'",
            "script-src 'self' 'unsafe-inline'",
            "style-src 'self' 'unsafe-inline'",
            "font-src 'self' data:",
            "img-src 'self' data:",
            `connect-src 'self' https://cognito-idp.${Aws.REGION}.amazonaws.com https://*.execute-api.${Aws.REGION}.amazonaws.com`,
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
    for (const fn of [platform.functions.worker, platform.functions.app, platform.functions.support]) {
      email.grantSend(fn);
      for (const [k, v] of Object.entries(email.env(config))) fn.addEnvironment(k, v);
    }

    const runner = new CodeRunner(this, "Runner", {
      config,
      table: data.table,
      projectsBucket: data.projectsBucket,
      userSecretsKey: data.userSecretsKey,
      httpApi: platform.http,
      authorizer: platform.authorizer,
    });

    const alerts = new sns.Topic(this, "Alerts", { topicName: resourceName(config, "alerts") });
    if (config.alertEmail) alerts.addSubscription(new subs.EmailSubscription(config.alertEmail));
    // New support tickets notify on-call staff.
    alerts.grantPublish(platform.functions.support);
    platform.functions.support.addEnvironment("ALERT_TOPIC_ARN", alerts.topicArn);

    // Coding agent execution: workspace containers, VPC relay, and the headless-browser checker.
    const agent = new AgentWorkspace(this, "Agent", {
      config,
      table: data.table,
      projectsBucket: data.projectsBucket,
      vpc: runner.vpc,
      cluster: runner.cluster,
    });
    agent.grantWorker(platform.functions.worker);
    agent.grantStopWorkspaces(platform.functions.workerFailure);
    agent.grantStopWorkspaces(platform.functions.sweeper);
    data.projectsBucket.grantRead(platform.functions.worker);

    const admin = new AdminApi(this, "Admin", {
      config,
      table: data.table,
      staffPool: staff.userPool,
      staffClient: staff.consoleClient,
      customerPool: customers.userPool,
      allowedOrigins: [...(console_ ? [console_.url] : []), ...config.consoleOrigins],
      runner,
      appsBucket: apps.bucket,
      appsBaseUrl: apps.baseUrl,
      appSecret: data.appSecret,
      alertTopic: alerts,
      email,
      wafEnvironment: customers.wafEnvironment,
      wafPolicy: customers.wafPolicy,
    });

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
    });
    console_?.deploy(path.join(REPO_ROOT, "apps/console/out"), {
      stage: config.stage,
      region: Aws.REGION,
      staffPoolId: staff.userPool.userPoolId,
      staffClientId: staff.consoleClient.userPoolClientId,
      adminApiUrl: admin.url,
    });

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

    // ── Outputs ───────────────────────────────────────────────────────────────
    const output = (key: string, value: string, description?: string) => new CfnOutput(this, key, { value, description });
    output("SiteUrl", web.url, "Customer web app");
    if (console_) output("ConsoleUrl", console_.url, "Staff console (bundled hosting)");
    output("AppsUrl", apps.baseUrl, "Published user apps");
    output("HttpApiUrl", platform.httpUrl);
    output("WsUrl", platform.wsUrl);
    output("AdminApiUrl", admin.url, "Admin API for the staff console");
    output("StripeWebhookUrl", `${platform.httpUrl}/billing/webhook`);
    output("UserPoolId", customers.userPool.userPoolId);
    output("UserPoolClientId", customers.webClient.userPoolClientId);
    output("StaffPoolId", staff.userPool.userPoolId);
    output("StaffClientId", staff.consoleClient.userPoolClientId);
    output("TableName", data.table.tableName);
    output("AppSecretArn", data.appSecret.secretArn);
  }
}
