import * as path from "node:path";
import {
  Aws,
  Duration,
  NestedStack,
  RemovalPolicy,
  Size,
  aws_apigatewayv2 as apigw,
  aws_apigatewayv2_integrations as integrations,
  aws_cloudfront as cloudfront,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_nodejs as nodejs,
  aws_logs as logs,
  custom_resources as cr,
  type aws_apigatewayv2_authorizers as authorizers,
  type aws_dynamodb as dynamodb,
  type aws_s3 as s3,
} from "aws-cdk-lib";
import type { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { REPO_ROOT, resourceName, RETENTION, ServiceFunction } from "../shared.js";

export interface MediaStackProps {
  config: StageConfig;
  table: dynamodb.ITableV2;
  projectsBucket: s3.IBucket;
  appsBucket: s3.IBucket;
  /** Generated images/videos bucket + CDN (absent on stages without image generation). */
  assetsBucket?: s3.IBucket;
  assetsBaseUrl?: string;
  http: apigw.HttpApi;
  authorizer: authorizers.HttpUserPoolAuthorizer;
  /** The published-apps response headers policy (same sandbox CSP on custom domains). */
  appsHeadersPolicyId: string;
}

/**
 * Media and published-app extras, in their own nested stack (the main stack is close to
 * CloudFormation's 500-resource limit):
 *   - chat attachments (presigned uploads of images/videos the agent reads),
 *   - visitor analytics for published apps (a tiny beacon → daily counters),
 *   - custom domains for published apps (CloudFront SaaS Manager: one multi-tenant distribution,
 *     one tenant per domain with a CloudFront-managed certificate),
 *   - the video renderer (Chromium + ffmpeg + Amazon Polly) behind the agent's create_video.
 */
export class MediaStack extends NestedStack {
  readonly videoRender?: nodejs.NodejsFunction;
  /** us-west-2 bucket Luma Ray2 writes clips to (Bedrock only writes in the model's Region). */
  readonly clipBucketName: string;
  readonly tenantDistributionId: string;
  readonly routingEndpoint: string;
  private readonly tenantPolicy: iam.PolicyStatement;
  private readonly tenantEnv: Record<string, string>;

  /**
   * The worker's media permissions, as a managed policy here (the worker's inline policy is at its
   * size limit): the video renderer, Luma Ray2 in us-west-2 and the clip bucket.
   */
  grantWorker(worker: lambda.Function) {
    const statements = [
      new iam.PolicyStatement({
        actions: ["bedrock:InvokeModel", "bedrock:StartAsyncInvoke", "bedrock:GetAsyncInvoke"],
        resources: [`arn:aws:bedrock:us-west-2::foundation-model/luma.ray-v2:0`, `arn:aws:bedrock:us-west-2:${Aws.ACCOUNT_ID}:async-invoke/*`],
      }),
      new iam.PolicyStatement({ actions: ["s3:PutObject", "s3:GetObject", "s3:DeleteObject", "s3:ListBucket"], resources: [`arn:aws:s3:::${this.clipBucketName}`, `arn:aws:s3:::${this.clipBucketName}/*`] }),
      // Luma Ray2 is sold through AWS Marketplace; the account is subscribed, the worker only checks it.
      new iam.PolicyStatement({ actions: ["aws-marketplace:ViewSubscriptions"], resources: ["*"] }),
      ...(this.videoRender ? [new iam.PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [this.videoRender.functionArn] })] : []),
    ];
    new iam.ManagedPolicy(this, "WorkerMedia", { statements, roles: [worker.role!] });
  }

  /** Project deletion releases the project's custom domain (services/api/src/lib/deletion.ts). */
  grantDomainRemoval(fn: lambda.Function) {
    fn.addToRolePolicy(this.tenantPolicy);
    for (const [k, v] of Object.entries(this.tenantEnv)) fn.addEnvironment(k, v);
  }

  constructor(scope: Construct, id: string, props: MediaStackProps) {
    super(scope, id);
    const { config } = props;

    // ── Custom domains ────────────────────────────────────────────────────────
    const oac = new cloudfront.CfnOriginAccessControl(this, "TenantOac", {
      originAccessControlConfig: { name: resourceName(config, "apps-tenants-oac"), originAccessControlOriginType: "s3", signingBehavior: "always", signingProtocol: "sigv4" },
    });
    // Every path of a single-page app serves its index.html; files with an extension are served as-is.
    const router = new cloudfront.Function(this, "TenantRouter", {
      functionName: resourceName(config, "apps-tenant-router"),
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`function handler(event) {
  var r = event.request;
  var last = r.uri.split('/').pop();
  if (last.indexOf('.') === -1) r.uri = '/index.html';
  return r;
}`),
    });
    const tenants = new cloudfront.CfnDistribution(this, "AppTenants", {
      distributionConfig: {
        comment: resourceName(config, "apps-custom-domains"),
        enabled: true,
        connectionMode: "tenant-only",
        httpVersion: "http2and3",
        tenantConfig: { parameterDefinitions: [{ name: "slug", definition: { stringSchema: { required: true, comment: "Published app folder in the apps bucket" } } }] },
        origins: [
          {
            id: "apps",
            domainName: props.appsBucket.bucketRegionalDomainName,
            originPath: "/{{slug}}",
            originAccessControlId: oac.attrId,
            s3OriginConfig: { originAccessIdentity: "" },
          },
        ],
        defaultCacheBehavior: {
          targetOriginId: "apps",
          viewerProtocolPolicy: "redirect-to-https",
          compress: true,
          cachePolicyId: cloudfront.CachePolicy.CACHING_OPTIMIZED.cachePolicyId,
          responseHeadersPolicyId: props.appsHeadersPolicyId,
          functionAssociations: [{ eventType: "viewer-request", functionArn: router.functionArn }],
        },
        customErrorResponses: [403, 404].map((errorCode) => ({ errorCode, responseCode: 404, responsePagePath: "/index.html", errorCachingMinTtl: 60 })),
        viewerCertificate: { cloudFrontDefaultCertificate: true, sslSupportMethod: "sni-only", minimumProtocolVersion: "TLSv1.2_2021" },
      },
    });
    const group = new cloudfront.CfnConnectionGroup(this, "AppDomains", { name: resourceName(config, "app-domains"), enabled: true, ipv6Enabled: true });
    this.tenantDistributionId = tenants.attrId;
    this.routingEndpoint = group.attrRoutingEndpoint;
    const tenantsArn = `arn:aws:cloudfront::${Aws.ACCOUNT_ID}:distribution/${tenants.attrId}`;
    props.appsBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        actions: ["s3:GetObject"],
        resources: [props.appsBucket.arnForObjects("*")],
        principals: [new iam.ServicePrincipal("cloudfront.amazonaws.com")],
        conditions: { StringEquals: { "AWS:SourceArn": tenantsArn } },
      }),
    );

    this.tenantPolicy = new iam.PolicyStatement({
      actions: ["cloudfront:GetDistributionTenant", "cloudfront:UpdateDistributionTenant", "cloudfront:DeleteDistributionTenant"],
      resources: [`arn:aws:cloudfront::${Aws.ACCOUNT_ID}:distribution-tenant/*`, tenantsArn],
    });
    this.tenantEnv = { TENANT_DISTRIBUTION_ID: tenants.attrId, CONNECTION_GROUP_ID: group.attrId, ROUTING_ENDPOINT: group.attrRoutingEndpoint };

    // ── Extras API (attachments, analytics, domains) ──────────────────────────
    const extras = new ServiceFunction(this, "Extras", { config, table: props.table, entry: "http/extras.ts", handler: "main", timeout: Duration.seconds(29) });
    extras.addEnvironments({
      BUCKET_NAME: props.projectsBucket.bucketName,
      TENANT_DISTRIBUTION_ID: tenants.attrId,
      CONNECTION_GROUP_ID: group.attrId,
      ROUTING_ENDPOINT: group.attrRoutingEndpoint,
    });
    props.projectsBucket.grantPut(extras, "attachments/*");
    props.projectsBucket.grantRead(extras, "attachments/*");
    extras.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "cloudfront:CreateDistributionTenant",
          "cloudfront:GetDistributionTenant",
          "cloudfront:UpdateDistributionTenant",
          "cloudfront:DeleteDistributionTenant",
          "cloudfront:GetManagedCertificateDetails",
          "cloudfront:VerifyDnsConfiguration",
          "cloudfront:CreateInvalidationForDistributionTenant",
          "cloudfront:TagResource",
        ],
        resources: [tenantsArn, `arn:aws:cloudfront::${Aws.ACCOUNT_ID}:distribution-tenant/*`, `arn:aws:cloudfront::${Aws.ACCOUNT_ID}:connection-group/${group.attrId}`],
      }),
    );
    // The managed certificate is requested by CloudFront in ACM on the caller's behalf.
    extras.addToRolePolicy(new iam.PolicyStatement({ actions: ["acm:RequestCertificate", "acm:DescribeCertificate", "acm:ListCertificates"], resources: ["*"] }));

    const int = new integrations.HttpLambdaIntegration("ExtrasInt", extras, { scopePermissionToRoute: false });
    const route = (p: string, method: apigw.HttpMethod, isPublic = false) =>
      new apigw.HttpRoute(this, `R${method}${p.replace(/[^A-Za-z]/g, "")}`, {
        httpApi: props.http,
        routeKey: apigw.HttpRouteKey.with(p, method),
        integration: int,
        ...(isPublic ? {} : { authorizer: props.authorizer }),
      });
    route("/attachments", apigw.HttpMethod.POST);
    route("/projects/{projectId}/analytics", apigw.HttpMethod.GET);
    route("/projects/{projectId}/domain", apigw.HttpMethod.GET);
    route("/projects/{projectId}/domain", apigw.HttpMethod.POST);
    // Visitor beacon from published apps (public, rate-limited, counts only).
    route("/a/{projectId}", apigw.HttpMethod.POST, true);

    // ── AI video clips (Luma Ray2, us-west-2) ─────────────────────────────────
    // Bedrock writes async results only to a bucket in the model's Region, so this bucket lives in
    // us-west-2 (made with API calls: the stack is in us-east-1). Clips are copied to the assets
    // CDN and deleted; a 1-day lifecycle rule is the backstop. Kept if the stack is deleted.
    this.clipBucketName = `${resourceName(config, "video-clips")}-${Aws.ACCOUNT_ID}`;
    const westCall = (id: string, action: string, parameters: Record<string, unknown>, ignore?: string) =>
      new cr.AwsCustomResource(this, id, {
        onCreate: { service: "S3", action, region: "us-west-2", parameters, physicalResourceId: cr.PhysicalResourceId.of(`${this.clipBucketName}-${id}`), ...(ignore ? { ignoreErrorCodesMatching: ignore } : {}) },
        onUpdate: { service: "S3", action, region: "us-west-2", parameters, physicalResourceId: cr.PhysicalResourceId.of(`${this.clipBucketName}-${id}`), ...(ignore ? { ignoreErrorCodesMatching: ignore } : {}) },
        policy: cr.AwsCustomResourcePolicy.fromStatements([new iam.PolicyStatement({ actions: ["s3:CreateBucket", "s3:PutBucketPublicAccessBlock", "s3:PutLifecycleConfiguration", "s3:PutEncryptionConfiguration"], resources: [`arn:aws:s3:::${this.clipBucketName}`] })]),
        installLatestAwsSdk: false,
      });
    const created = westCall("ClipBucket", "createBucket", { Bucket: this.clipBucketName, CreateBucketConfiguration: { LocationConstraint: "us-west-2" } }, "BucketAlreadyOwnedByYou");
    westCall("ClipBucketBlock", "putPublicAccessBlock", { Bucket: this.clipBucketName, PublicAccessBlockConfiguration: { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true } }).node.addDependency(created);
    westCall("ClipBucketLifecycle", "putBucketLifecycleConfiguration", { Bucket: this.clipBucketName, LifecycleConfiguration: { Rules: [{ ID: "expire", Status: "Enabled", Filter: { Prefix: "" }, Expiration: { Days: 1 } }] } }).node.addDependency(created);

    // ── Video renderer (agent create_video) ───────────────────────────────────
    if (props.assetsBucket && props.assetsBaseUrl) {
      const name = resourceName(config, "video-render");
      this.videoRender = new nodejs.NodejsFunction(this, "VideoRender", {
        functionName: name,
        entry: path.join(REPO_ROOT, "services/api/src/media/video-render.ts"),
        handler: "main",
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.X86_64,
        timeout: Duration.minutes(10),
        memorySize: 3008,
        ephemeralStorageSize: Size.gibibytes(4),
        environment: { ASSETS_BUCKET: props.assetsBucket.bucketName, ASSETS_BASE_URL: props.assetsBaseUrl },
        logGroup: new logs.LogGroup(this, "VideoRenderLogs", { logGroupName: `/aws/lambda/${name}`, retention: RETENTION[config.logRetentionDays], removalPolicy: RemovalPolicy.DESTROY }),
        bundling: {
          format: nodejs.OutputFormat.ESM,
          target: "node22",
          minify: true,
          // Binaries resolved by path: installed, not bundled.
          nodeModules: ["@sparticuz/chromium", "puppeteer-core", "ffmpeg-static"],
          mainFields: ["module", "main"],
          banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
        },
      });
      props.assetsBucket.grantPut(this.videoRender);
      this.videoRender.addToRolePolicy(new iam.PolicyStatement({ actions: ["polly:SynthesizeSpeech"], resources: ["*"] }));
    }
  }
}
