import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Aws,
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps,
  Tags,
  aws_apigatewayv2 as apigw,
  aws_apigatewayv2_authorizers as authorizers,
  aws_apigatewayv2_integrations as integrations,
  aws_cloudfront as cloudfront,
  aws_cloudfront_origins as origins,
  aws_cloudwatch as cw,
  aws_cloudwatch_actions as cwActions,
  aws_cognito as cognito,
  aws_dynamodb as dynamodb,
  aws_events as events,
  aws_events_targets as targets,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_nodejs as nodejs,
  aws_logs as logs,
  aws_s3 as s3,
  aws_s3_deployment as s3deploy,
  aws_secretsmanager as secrets,
  aws_sns as sns,
  aws_sns_subscriptions as subs,
  aws_wafv2 as waf,
} from "aws-cdk-lib";
import type { Construct } from "constructs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const src = (p: string) => path.join(root, "services/api/src", p);

export interface CodaqStackProps extends StackProps {
  stage: "dev" | "prod";
  alertEmail?: string;
  monthlyBudgetUsd: number;
  globalDailyRawCapUsd: number;
  freeDailyRawCapUsd: number;
  extraOrigins: string[];
}

/** Bedrock models Codaq may invoke (inference profiles + their regional foundation models). */
const BEDROCK_MODELS = [
  "anthropic.claude-opus-4-6-v1",
  "anthropic.claude-sonnet-4-6",
  "anthropic.claude-haiku-4-5-20251001-v1:0",
  "meta.llama4-maverick-17b-instruct-v1:0",
  "amazon.nova-pro-v1:0",
  "amazon.nova-micro-v1:0",
];

export class CodaqStack extends Stack {
  constructor(scope: Construct, id: string, props: CodaqStackProps) {
    super(scope, id, props);
    const { stage } = props;
    const prod = stage === "prod";
    const name = (s: string) => `codaq-${stage}-${s}`;
    Tags.of(this).add("project", "codaq");
    Tags.of(this).add("stage", stage);

    // ───────────────────────── Alerts ─────────────────────────
    const alerts = new sns.Topic(this, "Alerts", { topicName: name("alerts") });
    if (props.alertEmail) alerts.addSubscription(new subs.EmailSubscription(props.alertEmail));

    // ───────────────────────── Data ─────────────────────────
    const table = new dynamodb.TableV2(this, "Table", {
      tableName: name("main"),
      partitionKey: { name: "PK", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "SK", type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      timeToLiveAttribute: "ttl",
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: prod,
      removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      globalSecondaryIndexes: [
        {
          indexName: "GSI1",
          partitionKey: { name: "GSI1PK", type: dynamodb.AttributeType.STRING },
          sortKey: { name: "GSI1SK", type: dynamodb.AttributeType.STRING },
        },
        {
          indexName: "GSI2",
          partitionKey: { name: "GSI2PK", type: dynamodb.AttributeType.STRING },
          sortKey: { name: "GSI2SK", type: dynamodb.AttributeType.STRING },
        },
      ],
    });

    const projectsBucket = new s3.Bucket(this, "Projects", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !prod,
      lifecycleRules: [{ abortIncompleteMultipartUploadAfter: Duration.days(1) }],
    });

    const appSecret = new secrets.Secret(this, "AppSecret", {
      secretName: name("app"),
      description: "Codaq system credentials (signup HMAC key, Stripe, GitHub OAuth).",
      generateSecretString: {
        secretStringTemplate: JSON.stringify({}),
        generateStringKey: "signupHmacKey",
        passwordLength: 64,
        excludePunctuation: true,
      },
      removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    });

    // ───────────────────────── Lambda factory ─────────────────────────
    const fn = (id: string, entry: string, handler: string, opts: Partial<nodejs.NodejsFunctionProps> = {}) => {
      const f = new nodejs.NodejsFunction(this, id, {
        functionName: name(id.toLowerCase()),
        entry: src(entry),
        handler,
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 512,
        timeout: Duration.seconds(15),
        tracing: lambda.Tracing.DISABLED,
        logGroup: new logs.LogGroup(this, `${id}Logs`, {
          logGroupName: `/aws/lambda/${name(id.toLowerCase())}`,
          retention: prod ? logs.RetentionDays.ONE_MONTH : logs.RetentionDays.TWO_WEEKS,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
        bundling: {
          format: nodejs.OutputFormat.ESM,
          target: "node22",
          minify: true,
          sourceMap: true,
          mainFields: ["module", "main"],
          banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
        },
        environment: {
          STAGE: stage,
          TABLE_NAME: table.tableName,
          BUCKET_NAME: projectsBucket.bucketName,
          APP_SECRET_ARN: appSecret.secretArn,
          NODE_OPTIONS: "--enable-source-maps",
          GLOBAL_DAILY_RAW_CAP_USD: String(props.globalDailyRawCapUsd),
          FREE_DAILY_RAW_CAP_USD: String(props.freeDailyRawCapUsd),
        },
        ...opts,
      });
      table.grantReadWriteData(f);
      return f;
    };

    // ───────────────────────── Auth ─────────────────────────
    const preSignUp = fn("PreSignUp", "auth/triggers.ts", "preSignUp");
    const postConfirmation = fn("PostConfirmation", "auth/triggers.ts", "postConfirmation");
    appSecret.grantRead(preSignUp);

    const userPool = new cognito.UserPool(this, "UserPool", {
      userPoolName: name("users"),
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true }, fullname: { required: false, mutable: true } },
      passwordPolicy: { minLength: 10, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: false },
      mfa: cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { otp: true, sms: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
      deletionProtection: prod,
      removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      userVerification: {
        emailSubject: "Your Codaq verification code",
        emailBody: "Welcome to Codaq! Your verification code is {####}",
        emailStyle: cognito.VerificationEmailStyle.CODE,
      },
      lambdaTriggers: { preSignUp, postConfirmation },
    });
    const userPoolClient = userPool.addClient("WebClient", {
      userPoolClientName: name("web"),
      authFlows: { userSrp: true },
      generateSecret: false,
      preventUserExistenceErrors: true,
      idTokenValidity: Duration.hours(1),
      accessTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
      enableTokenRevocation: true,
    });
    new cognito.CfnUserPoolGroup(this, "AdminGroup", {
      userPoolId: userPool.userPoolId,
      groupName: "ADMIN",
      description: "Codaq platform administrators",
    });
    // FraudShield edge block list. In prod it's enforced by AWS WAF on Cognito (~$9/month);
    // in every stage our API also checks the DynamoDB block list itself.
    const blockedIps = prod
      ? new waf.CfnIPSet(this, "BlockedIps", { name: name("blocked-ips"), scope: "REGIONAL", ipAddressVersion: "IPV4", addresses: [] })
      : null;
    if (blockedIps) {
    const webAcl = new waf.CfnWebACL(this, "AuthWaf", {
      name: name("auth"),
      scope: "REGIONAL",
      defaultAction: { allow: {} },
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: name("auth"), sampledRequestsEnabled: true },
      rules: [
        {
          name: "BlockedIps",
          priority: 0,
          action: { block: {} },
          statement: { ipSetReferenceStatement: { arn: blockedIps.attrArn } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "BlockedIps", sampledRequestsEnabled: true },
        },
        {
          name: "IpReputation",
          priority: 1,
          overrideAction: { none: {} },
          statement: { managedRuleGroupStatement: { vendorName: "AWS", name: "AWSManagedRulesAmazonIpReputationList" } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "IpReputation", sampledRequestsEnabled: true },
        },
        {
          name: "RateLimitPerIp",
          priority: 2,
          action: { block: {} },
          statement: { rateBasedStatement: { limit: 300, aggregateKeyType: "IP", evaluationWindowSec: 300 } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "RateLimitPerIp", sampledRequestsEnabled: true },
        },
      ],
    });
    new waf.CfnWebACLAssociation(this, "AuthWafAssoc", { resourceArn: userPool.userPoolArn, webAclArn: webAcl.attrArn });
    }
    const wafEnv: Record<string, string> = blockedIps ? { WAF_IPSET_ID: blockedIps.attrId, WAF_IPSET_NAME: blockedIps.name! } : {};
    const wafPolicy = blockedIps
      ? new iam.PolicyStatement({ actions: ["wafv2:GetIPSet", "wafv2:UpdateIPSet"], resources: [blockedIps.attrArn] })
      : null;

    // ───────────────────────── Web hosting (static export on S3 + CloudFront) ─────────────────────────
    const siteBucket = new s3.Bucket(this, "Site", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    const headers = new cloudfront.ResponseHeadersPolicy(this, "SecurityHeaders", {
      responseHeadersPolicyName: name("security-headers"),
      securityHeadersBehavior: {
        strictTransportSecurity: { accessControlMaxAge: Duration.days(730), includeSubdomains: true, preload: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.SAMEORIGIN, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
      },
      customHeadersBehavior: {
        customHeaders: [{ header: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()", override: true }],
      },
    });
    // Rewrites /home -> /home.html etc. for the static export (and keeps / and assets intact).
    const rewrite = new cloudfront.Function(this, "Rewrite", {
      functionName: name("rewrite"),
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`
function handler(event) {
  var r = event.request;
  var uri = r.uri;
  if (uri.endsWith('/')) { r.uri = uri === '/' ? '/index.html' : uri.slice(0, -1) + '.html'; }
  else if (!uri.includes('.', uri.lastIndexOf('/'))) { r.uri = uri + '.html'; }
  return r;
}`),
    });
    const distribution = new cloudfront.Distribution(this, "Cdn", {
      comment: name("web"),
      defaultRootObject: "index.html",
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        compress: true,
        functionAssociations: [{ function: rewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      // S3 with OAC returns 403 for missing keys.
      errorResponses: [403, 404].map((httpStatus) => ({
        httpStatus,
        responseHttpStatus: 404,
        responsePagePath: "/404.html",
        ttl: Duration.minutes(5),
      })),
    });
    const siteUrl = `https://${distribution.distributionDomainName}`;
    const allowedOrigins = [siteUrl, ...props.extraOrigins];

    // ───────────────────────── HTTP API ─────────────────────────
    const httpApi = new apigw.HttpApi(this, "HttpApi", {
      apiName: name("http"),
      corsPreflight: {
        allowOrigins: allowedOrigins,
        allowMethods: [apigw.CorsHttpMethod.GET, apigw.CorsHttpMethod.POST, apigw.CorsHttpMethod.PUT, apigw.CorsHttpMethod.DELETE],
        allowHeaders: ["authorization", "content-type"],
        maxAge: Duration.hours(1),
      },
    });
    const stageCfn = httpApi.defaultStage!.node.defaultChild as apigw.CfnStage;
    stageCfn.defaultRouteSettings = { throttlingRateLimit: 100, throttlingBurstLimit: 200 };

    const jwt = new authorizers.HttpUserPoolAuthorizer("Jwt", userPool, { userPoolClients: [userPoolClient] });

    const common = { USER_POOL_ID: userPool.userPoolId, USER_POOL_CLIENT_ID: userPoolClient.userPoolClientId };
    const signupFn = fn("Signup", "http/signup.ts", "main");
    Object.entries({ ...common, ...wafEnv }).forEach(([k, v]) => signupFn.addEnvironment(k, v));
    appSecret.grantRead(signupFn);
    if (wafPolicy) signupFn.addToRolePolicy(wafPolicy);
    signupFn.addToRolePolicy(new iam.PolicyStatement({ actions: ["cognito-idp:AdminGetUser"], resources: [userPool.userPoolArn] }));

    const appFn = fn("App", "http/app.ts", "main");
    projectsBucket.grantReadWrite(appFn);

    const adminFn = fn("Admin", "http/admin.ts", "main");
    Object.entries(common).forEach(([k, v]) => adminFn.addEnvironment(k, v));
    adminFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["cognito-idp:AdminDisableUser", "cognito-idp:AdminEnableUser", "cognito-idp:AdminUserGlobalSignOut"],
        resources: [userPool.userPoolArn],
      }),
    );

    httpApi.addRoutes({ path: "/auth/signup", methods: [apigw.HttpMethod.POST], integration: new integrations.HttpLambdaIntegration("SignupInt", signupFn) });
    const appInt = new integrations.HttpLambdaIntegration("AppInt", appFn);
    for (const [p, m] of [
      ["/me", apigw.HttpMethod.GET],
      ["/me/ledger", apigw.HttpMethod.GET],
      ["/projects", apigw.HttpMethod.GET],
      ["/projects", apigw.HttpMethod.POST],
      ["/projects/{projectId}", apigw.HttpMethod.GET],
      ["/projects/{projectId}/files", apigw.HttpMethod.PUT],
      ["/projects/{projectId}/generations", apigw.HttpMethod.GET],
      ["/projects/{projectId}/restore/{version}", apigw.HttpMethod.POST],
    ] as const) {
      httpApi.addRoutes({ path: p, methods: [m], integration: appInt, authorizer: jwt });
    }
    const adminInt = new integrations.HttpLambdaIntegration("AdminInt", adminFn);
    for (const [p, m] of [
      ["/admin/stats", apigw.HttpMethod.GET],
      ["/admin/users", apigw.HttpMethod.GET],
      ["/admin/users/{sub}", apigw.HttpMethod.GET],
      ["/admin/users/{sub}/actions", apigw.HttpMethod.POST],
      ["/admin/fraud", apigw.HttpMethod.GET],
    ] as const) {
      httpApi.addRoutes({ path: p, methods: [m], integration: adminInt, authorizer: jwt });
    }

    // ───────────────────────── WebSocket API + generation worker ─────────────────────────
    const worker = fn("Worker", "worker/generate.ts", "main", { timeout: Duration.minutes(10), memorySize: 1024 });
    projectsBucket.grantReadWrite(worker);
    // Never retry async generations: a retry would re-run (and re-bill) a model call.
    worker.configureAsyncInvoke({ retryAttempts: 0, maxEventAge: Duration.minutes(2) });
    worker.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
        resources: [
          ...BEDROCK_MODELS.map((m) => `arn:aws:bedrock:*::foundation-model/${m}`),
          ...BEDROCK_MODELS.map((m) => `arn:aws:bedrock:${Aws.REGION}:${Aws.ACCOUNT_ID}:inference-profile/us.${m}`),
        ],
      }),
    );

    const wsConnect = fn("WsConnect", "ws/handlers.ts", "connect");
    const wsDisconnect = fn("WsDisconnect", "ws/handlers.ts", "disconnect");
    const wsMessage = fn("WsMessage", "ws/handlers.ts", "message");
    for (const f of [wsConnect, wsMessage]) Object.entries(common).forEach(([k, v]) => f.addEnvironment(k, v));
    wsMessage.addEnvironment("WORKER_FUNCTION_NAME", worker.functionName);
    worker.grantInvoke(wsMessage);

    const wsApi = new apigw.WebSocketApi(this, "WsApi", {
      apiName: name("ws"),
      connectRouteOptions: { integration: new integrations.WebSocketLambdaIntegration("ConnInt", wsConnect) },
      disconnectRouteOptions: { integration: new integrations.WebSocketLambdaIntegration("DiscInt", wsDisconnect) },
      defaultRouteOptions: { integration: new integrations.WebSocketLambdaIntegration("MsgInt", wsMessage) },
    });
    const wsStage = new apigw.WebSocketStage(this, "WsStage", {
      webSocketApi: wsApi,
      stageName: "live",
      autoDeploy: true,
      throttle: { rateLimit: 50, burstLimit: 100 },
    });
    const wsCallbackUrl = `https://${wsApi.apiId}.execute-api.${Aws.REGION}.amazonaws.com/${wsStage.stageName}`;
    for (const f of [worker, wsMessage]) {
      f.addEnvironment("WS_ENDPOINT", wsCallbackUrl);
      wsStage.grantManagementApiAccess(f);
    }

    // ───────────────────────── Scheduled jobs ─────────────────────────
    const sweeper = fn("Sweeper", "jobs/sweeper.ts", "main", { timeout: Duration.minutes(5) });
    Object.entries(wafEnv).forEach(([k, v]) => sweeper.addEnvironment(k, v));
    if (wafPolicy) sweeper.addToRolePolicy(wafPolicy);
    new events.Rule(this, "SweepSchedule", {
      schedule: events.Schedule.rate(Duration.minutes(10)),
      targets: [new targets.LambdaFunction(sweeper, { retryAttempts: 1 })],
    });

    // ───────────────────────── Static site + runtime config ─────────────────────────
    const webOut = path.join(root, "apps/web/out");
    new s3deploy.BucketDeployment(this, "DeploySite", {
      destinationBucket: siteBucket,
      sources: [
        s3deploy.Source.asset(webOut),
        s3deploy.Source.jsonData("config.json", {
          stage,
          region: Aws.REGION,
          userPoolId: userPool.userPoolId,
          userPoolClientId: userPoolClient.userPoolClientId,
          httpApiUrl: httpApi.apiEndpoint,
          wsUrl: wsStage.url,
        }),
      ],
      distribution,
      distributionPaths: ["/*"],
      memoryLimit: 512,
      prune: true,
    });

    // ───────────────────────── Health alarms ─────────────────────────
    const alarmOn = (id: string, metric: cw.IMetric, threshold: number) =>
      new cw.Alarm(this, id, {
        metric,
        threshold,
        evaluationPeriods: 1,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      }).addAlarmAction(new cwActions.SnsAction(alerts));
    alarmOn("WorkerErrors", worker.metricErrors({ period: Duration.minutes(5) }), 5);
    alarmOn("AppErrors", appFn.metricErrors({ period: Duration.minutes(5) }), 10);
    alarmOn("WorkerThrottles", worker.metricThrottles({ period: Duration.minutes(5) }), 5);

    // ───────────────────────── Outputs ─────────────────────────
    new CfnOutput(this, "SiteUrl", { value: siteUrl });
    new CfnOutput(this, "HttpApiUrl", { value: httpApi.apiEndpoint });
    new CfnOutput(this, "WsUrl", { value: wsStage.url });
    new CfnOutput(this, "UserPoolId", { value: userPool.userPoolId });
    new CfnOutput(this, "UserPoolClientId", { value: userPoolClient.userPoolClientId });
    new CfnOutput(this, "TableName", { value: table.tableName });
    new CfnOutput(this, "AppSecretArn", { value: appSecret.secretArn });
  }
}
