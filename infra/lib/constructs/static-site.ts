import { Duration, Fn, RemovalPolicy, aws_cloudfront as cloudfront, aws_cloudfront_origins as origins, aws_s3 as s3, aws_s3_deployment as s3deploy } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName } from "../shared.js";

export interface StaticSiteProps {
  config: StageConfig;
  /** Short name used in resource names, e.g. "web" or "console". */
  siteName: string;
  /** Web ACL (CloudFront scope) in front of the site. */
  webAclId?: string;
  /** Content-Security-Policy header value. */
  contentSecurityPolicy: string;
  frameOption?: cloudfront.HeadersFrameOption;
  /**
   * The site's pages ("/", "/login", …). When given, unknown pages are answered with /404.html by
   * the URL function instead of distribution-wide error pages, so an API proxied under this site
   * (see proxyApi) keeps its own 403/404 answers.
   */
  pages?: string[];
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

    const policy = (id: string, name: string, cacheControl?: string) => new cloudfront.ResponseHeadersPolicy(this, id, {
      responseHeadersPolicyName: resourceName(config, name),
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: props.contentSecurityPolicy, override: true },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(730), includeSubdomains: true, preload: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: props.frameOption ?? cloudfront.HeadersFrameOption.SAMEORIGIN, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
      },
      customHeadersBehavior: {
        customHeaders: [
          { header: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()", override: true },
          ...(cacheControl ? [{ header: "Cache-Control", value: cacheControl, override: true }] : []),
        ],
      },
    });
    const headers = policy("Headers", `${siteName}-headers`);
    // Browsers keep the build's hashed files for a year (a new build has new names) and images
    // for a week, so returning visitors and phones don't download the app again.
    const immutable = policy("ImmutableHeaders", `${siteName}-immutable`, "public, max-age=31536000, immutable");
    const images = policy("ImageHeaders", `${siteName}-images`, "public, max-age=604800");

    const cleanUrls = new cloudfront.Function(this, "CleanUrls", {
      functionName: resourceName(config, `${siteName}-urls`),
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`
function handler(event) {
  var r = event.request;
  var uri = r.uri;
  if (uri.endsWith('/')) { r.uri = uri === '/' ? '/index.html' : uri.slice(0, -1) + '.html'; }
  else if (!uri.includes('.', uri.lastIndexOf('/'))) { r.uri = uri + '.html'; }
${props.pages ? `  var pages = ${JSON.stringify(Object.fromEntries(props.pages.map((p) => [p === "/" ? "/index.html" : `${p}.html`, 1])))};
  if (r.uri.endsWith('.html') && !pages[r.uri]) { r.uri = '/404.html'; }` : ""}
  return r;
}`),
    });

    const origin = origins.S3BucketOrigin.withOriginAccessControl(bucket);
    this.distribution = new cloudfront.Distribution(this, "Cdn", {
      ...(props.webAclId ? { webAclId: props.webAclId } : {}),
      comment: resourceName(config, siteName),
      defaultRootObject: "index.html",
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        compress: true,
        functionAssociations: [{ function: cleanUrls, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: Object.fromEntries(
        ([["/_next/static/*", immutable], ["/images/*", images]] as const).map(([pattern, responseHeadersPolicy]) => [
          pattern,
          { origin, viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS, cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED, responseHeadersPolicy, compress: true },
        ]),
      ),
      // S3 behind OAC answers 403 for missing keys.
      errorResponses: props.pages ? undefined : [403, 404].map((httpStatus) => ({ httpStatus, responseHttpStatus: 404, responsePagePath: "/404.html", ttl: Duration.minutes(5) })),
    });
    this.url = `https://${this.distribution.distributionDomainName}`;
  }

  /**
   * Serves an API under this site's own address (e.g. /v1/* → the admin API), so the page only
   * talks to itself and its CSP can say connect-src 'self'. Nothing is cached; every viewer
   * header (including Authorization) is passed on, except Host.
   */
  proxyApi(pathPattern: string, apiEndpoint: string) {
    const domain = Fn.select(2, Fn.split("/", apiEndpoint)); // https://<id>.execute-api.<region>.amazonaws.com
    this.distribution.addBehavior(pathPattern, new origins.HttpOrigin(domain, { protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY }), {
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      compress: false, // the API compresses its own answers
    });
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
