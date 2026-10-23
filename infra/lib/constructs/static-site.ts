import { Duration, RemovalPolicy, aws_cloudfront as cloudfront, aws_cloudfront_origins as origins, aws_s3 as s3, aws_s3_deployment as s3deploy } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName } from "../shared.js";

export interface StaticSiteProps {
  config: StageConfig;
  /** Short name used in resource names, e.g. "web" or "console". */
  siteName: string;
  /** Content-Security-Policy header value. */
  contentSecurityPolicy: string;
  frameOption?: cloudfront.HeadersFrameOption;
}

/**
 * A Next.js static export served from a private S3 bucket through CloudFront, with strict
 * security headers and clean URLs (/home → /home.html).
 */
export class StaticSite extends Construct {
  readonly distribution: cloudfront.Distribution;
  readonly url: string;
  private readonly bucket: s3.Bucket;

  constructor(scope: Construct, id: string, props: StaticSiteProps) {
    super(scope, id);
    const { config, siteName } = props;

    const bucket = (this.bucket = new s3.Bucket(this, "Bucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    }));

    const headers = new cloudfront.ResponseHeadersPolicy(this, "Headers", {
      responseHeadersPolicyName: resourceName(config, `${siteName}-headers`),
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: props.contentSecurityPolicy, override: true },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(730), includeSubdomains: true, preload: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: props.frameOption ?? cloudfront.HeadersFrameOption.SAMEORIGIN, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
      },
      customHeadersBehavior: {
        customHeaders: [{ header: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()", override: true }],
      },
    });

    const cleanUrls = new cloudfront.Function(this, "CleanUrls", {
      functionName: resourceName(config, `${siteName}-urls`),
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

    this.distribution = new cloudfront.Distribution(this, "Cdn", {
      comment: resourceName(config, siteName),
      defaultRootObject: "index.html",
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        compress: true,
        functionAssociations: [{ function: cleanUrls, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      // S3 behind OAC answers 403 for missing keys.
      errorResponses: [403, 404].map((httpStatus) => ({ httpStatus, responseHttpStatus: 404, responsePagePath: "/404.html", ttl: Duration.minutes(5) })),
    });
    this.url = `https://${this.distribution.distributionDomainName}`;
  }

  /**
   * Uploads the static build plus /config.json (so one build works in every environment)
   * and invalidates the CDN. Separate from the constructor so APIs can reference `url` first.
   */
  deploy(buildDir: string, runtimeConfig: Record<string, string>) {
    new s3deploy.BucketDeployment(this, "Deploy", {
      destinationBucket: this.bucket,
      sources: [s3deploy.Source.asset(buildDir), s3deploy.Source.jsonData("config.json", runtimeConfig)],
      distribution: this.distribution,
      distributionPaths: ["/*"],
      memoryLimit: 512,
      prune: true,
    });
  }
}
