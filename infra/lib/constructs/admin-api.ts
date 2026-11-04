import {
  Aws,
  Duration,
  aws_apigatewayv2 as apigw,
  aws_apigatewayv2_authorizers as authorizers,
  aws_apigatewayv2_integrations as integrations,
  aws_iam as iam,
  type aws_cognito as cognito,
  type aws_dynamodb as dynamodb,
  type aws_s3 as s3,
  type aws_secretsmanager as secrets,
  type aws_sns as sns,
} from "aws-cdk-lib";
import { Construct } from "constructs";
import { ADMIN_ROUTES } from "../../../services/api/src/admin/routes.js";
import type { StageConfig } from "../../config/stages.js";
import { resourceName, ServiceFunction, bedrockRegionOf, bedrockProfileRegionOf } from "../shared.js";
import { BEDROCK_MODELS } from "./platform-api.js";
import type { CodeRunner } from "./code-runner.js";

export interface AdminApiProps {
  config: StageConfig;
  table: dynamodb.ITableV2;
  email: import("./email.js").SesEmail;
  staffPool: cognito.IUserPool;
  staffClient: cognito.IUserPoolClient;
  /** Customer pool: the Admin API disables/enables customer sign-in. */
  customerPool: cognito.IUserPool;
  allowedOrigins: string[];
  runner: CodeRunner;
  appsBucket: s3.IBucket;
  appsBaseUrl: string;
  appsDistributionId: string;
  appSecret: secrets.ISecret;
  alertTopic: sns.ITopic;
  wafEnvironment: Record<string, string>;
  wafPolicy: iam.PolicyStatement | null;
}

/**
 * The Admin API: a separate API Gateway that only accepts tokens from the STAFF pool.
 * The staff console (wherever it is hosted) talks to the platform exclusively through it.
 * Permissions are scoped to this stage's resources only.
 */
export class AdminApi extends Construct {
  readonly handler: ServiceFunction;
  readonly url: string;

  constructor(scope: Construct, id: string, props: AdminApiProps) {
    super(scope, id);
    const { config } = props;

    const api = new apigw.HttpApi(this, "Api", {
      apiName: resourceName(config, "admin"),
      description: "Codaq Admin API for the staff console",
      corsPreflight: props.allowedOrigins.length ? {
        allowOrigins: props.allowedOrigins,
        allowMethods: [apigw.CorsHttpMethod.GET, apigw.CorsHttpMethod.POST, apigw.CorsHttpMethod.PUT, apigw.CorsHttpMethod.DELETE],
        allowHeaders: ["authorization", "content-type", "idempotency-key"],
        maxAge: Duration.hours(1),
      } : undefined,
    });
    (api.defaultStage!.node.defaultChild as apigw.CfnStage).defaultRouteSettings = { throttlingRateLimit: 20, throttlingBurstLimit: 40 };

    const handler = (this.handler = new ServiceFunction(this, "AdminApi", {
      config,
      table: props.table,
      entry: "admin/handler.ts",
      handler: "main",
      // API requests are cut at 30 s by API Gateway; the longer limit is for the support agent's
      // investigations, which the function runs as asynchronous self-invocations.
      timeout: Duration.seconds(180),
      environment: {
        USER_POOL_ID: props.customerPool.userPoolId,
        STAFF_POOL_ID: props.staffPool.userPoolId,
        RUNNER_CLUSTER: props.runner.cluster.clusterName,
        RUNNER_LOG_GROUP: props.runner.logGroup.logGroupName,
        APPS_BUCKET_NAME: props.appsBucket.bucketName,
        APPS_BASE_URL: props.appsBaseUrl,
        APPS_DISTRIBUTION_ID: props.appsDistributionId,
        APP_SECRET_ARN: props.appSecret.secretArn,
        ALERT_TOPIC_ARN: props.alertTopic.topicArn,
        ...props.wafEnvironment,
      },
    }));
    const allow = (actions: string[], resources: string[], conditions?: Record<string, unknown>) =>
      handler.addToRolePolicy(new iam.PolicyStatement({ actions, resources, conditions }));

    allow(["cognito-idp:AdminDisableUser", "cognito-idp:AdminEnableUser", "cognito-idp:AdminUserGlobalSignOut"], [props.customerPool.userPoolArn]);
    allow(["cognito-idp:ListUsersInGroup"], [props.staffPool.userPoolArn]);
    // Staff & access management (SUPER_ADMIN): invite, assign/change roles, revoke access.
    allow(
      [
        "cognito-idp:AdminCreateUser",
        "cognito-idp:AdminAddUserToGroup",
        "cognito-idp:AdminRemoveUserFromGroup",
        "cognito-idp:AdminListGroupsForUser",
        "cognito-idp:AdminDisableUser",
        "cognito-idp:AdminEnableUser",
        "cognito-idp:AdminUserGlobalSignOut",
        "cognito-idp:AdminGetUser",
        "cognito-idp:ListUsers",
      ],
      [props.staffPool.userPoolArn],
    );
    // Runtime: stop runs and read their output.
    allow(["ecs:DescribeTasks", "ecs:StopTask"], ["*"], { ArnEquals: { "ecs:cluster": props.runner.cluster.clusterArn } });
    allow(["logs:GetLogEvents"], [`${props.runner.logGroup.logGroupArn}:*`]);
    // Agent monitoring: read this stage's Lambda logs.
    allow(["logs:FilterLogEvents"], [`arn:aws:logs:${Aws.REGION}:${Aws.ACCOUNT_ID}:log-group:/aws/lambda/${resourceName(config, "")}*`]);
    // Projects: take published apps down.
    props.appsBucket.grantRead(handler);
    props.appsBucket.grantDelete(handler);
    // Invalidate the CDN cache when an app is taken down, so it 404s promptly.
    allow(["cloudfront:CreateInvalidation"], [`arn:aws:cloudfront::${Aws.ACCOUNT_ID}:distribution/${props.appsDistributionId}`]);
    // Settings: integration status (secret values are only checked for presence, never returned).
    props.appSecret.grantRead(handler);
    // Connect Bachs (SUPER_ADMIN): store the pasted secret key and the webhook signing secret.
    allow(["secretsmanager:PutSecretValue"], [props.appSecret.secretArn]);
    allow(["sns:ListSubscriptionsByTopic"], [props.alertTopic.topicArn]);
    // Credit allocation: notify on-call staff that a request is pending/decided (best-effort).
    allow(["sns:Publish"], [props.alertTopic.topicArn]);
    // Branded transactional email (e.g. credit-allocation notice to the recipient).
    props.email.grantSend(handler);
    for (const [k, v] of Object.entries(props.email.env(config))) handler.addEnvironment(k, v);
    allow(["cloudwatch:DescribeAlarms"], ["*"]);
    allow(["bedrock:GetFoundationModelAvailability"], ["*"]);
    // AI usage: per-model Bedrock metrics and the billed Bedrock total.
    allow(["cloudwatch:GetMetricData", "cloudwatch:ListMetrics"], ["*"]);
    allow(["ce:GetCostAndUsage"], ["*"]);
    // Knowledge base: staff can test what the support assistant answers.
    allow(["bedrock:InvokeModel"], [
      ...BEDROCK_MODELS.map((m) => `arn:aws:bedrock:*::foundation-model/${m}`),
      ...BEDROCK_MODELS.map((m) => `arn:aws:bedrock:${bedrockProfileRegionOf(props.config)}:${Aws.ACCOUNT_ID}:inference-profile/us.${m}`),
      // Same models through the global profile (lib/bedrock.ts: used when a US daily quota runs out).
      ...BEDROCK_MODELS.map((m) => `arn:aws:bedrock:${bedrockProfileRegionOf(props.config)}:${Aws.ACCOUNT_ID}:inference-profile/global.${m}`),
    ]);
    // Support agent: the function starts investigations by invoking itself asynchronously (by name, no cycle).
    allow(["lambda:InvokeFunction"], [`arn:aws:lambda:${Aws.REGION}:${Aws.ACCOUNT_ID}:function:${resourceName(config, "adminapi")}`]);
    // Security: on-demand AI-assisted analysis of a case (lib/security-ai.ts).
    allow(["bedrock:InvokeModel"], ["arn:aws:bedrock:*::foundation-model/amazon.nova-micro-v1:0", `arn:aws:bedrock:${bedrockProfileRegionOf(props.config)}:${Aws.ACCOUNT_ID}:inference-profile/us.amazon.nova-micro-v1:0`]);
    if (props.wafPolicy) handler.addToRolePolicy(props.wafPolicy);

    const authorizer = new authorizers.HttpUserPoolAuthorizer("StaffJwt", props.staffPool, { userPoolClients: [props.staffClient] });
    const integration = new integrations.HttpLambdaIntegration("AdminInt", handler);
    // One catch-all route: the handler matches ADMIN_ROUTES itself (keeps the stack under
    // CloudFormation's resource limit; one route + permission per endpoint used ~120).
    void ADMIN_ROUTES;
    // Not ANY: that would include OPTIONS, sending the browser's CORS preflight through the
    // authorizer (401, "Failed to fetch"). Without an OPTIONS route API Gateway answers it.
    api.addRoutes({ path: "/v1/{proxy+}", methods: [apigw.HttpMethod.GET, apigw.HttpMethod.POST, apigw.HttpMethod.PUT, apigw.HttpMethod.DELETE], integration, authorizer });

    this.url = api.apiEndpoint;
  }
}
