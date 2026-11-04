import { Duration, RemovalPolicy, aws_cloudfront as cloudfront, aws_cloudfront_origins as origins, aws_s3 as s3, aws_s3_deployment as s3deploy } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName } from "../shared.js";

/**
 * Hosting for apps users publish: a separate bucket and CDN on a different origin from the
 * platform, so user code can never read Codaq cookies, storage or tokens.
 * URL shape: https://<apps-domain>/<slug>/
 */
export class PublishedApps extends Construct {
  readonly bucket: s3.Bucket;
  readonly baseUrl: string;
  readonly distributionId: string;
  readonly headersPolicyId: string;

  constructor(scope: Construct, id: string, config: StageConfig, opts: { webAclId?: string } = {}) {
    super(scope, id);

    // Each published app is served with a CSP `sandbox` directive and NO allow-same-origin, so
    // every app document gets its own opaque origin. One app can't read another's localStorage,
    // cookies or DOM: the same isolation the editor preview uses.
    const headers = new cloudfront.ResponseHeadersPolicy(this, "Headers", {
      responseHeadersPolicyName: resourceName(config, "apps-headers"),
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          contentSecurityPolicy: "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads",
          override: true,
        },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(730), includeSubdomains: true, preload: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
      },
    });

    this.bucket = new s3.Bucket(this, "Bucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !config.retainData,
    });

    const router = new cloudfront.Function(this, "Router", {
      functionName: resourceName(config, "apps-router"),
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`
var HOME = ${JSON.stringify(config.publicSiteUrl)};
function handler(event) {
  var r = event.request;
  var parts = r.uri.split('/').filter(function (p) { return p; });
  if (parts.length === 0) return { statusCode: 302, statusDescription: 'Found', headers: { location: { value: HOME } } };
  if (parts.length === 1 && !r.uri.endsWith('/')) return { statusCode: 301, statusDescription: 'Moved', headers: { location: { value: '/' + parts[0] + '/' } } };
  // Single-page apps: every path under /<slug>/ serves that app's index.html.
  r.uri = '/' + parts[0] + '/index.html';
  return r;
}`),
    });

    const cdn = new cloudfront.Distribution(this, "Cdn", {
      ...(opts.webAclId ? { webAclId: opts.webAclId } : {}),
      comment: resourceName(config, "apps"),
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(this.bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        compress: true,
        functionAssociations: [{ function: router, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      errorResponses: [403, 404].map((httpStatus) => ({ httpStatus, responseHttpStatus: 404, responsePagePath: "/_codaq/404.html", ttl: Duration.minutes(1) })),
    });
    this.baseUrl = `https://${cdn.distributionDomainName}`;
    this.distributionId = cdn.distributionId;
    this.headersPolicyId = headers.responseHeadersPolicyId;

    new s3deploy.BucketDeployment(this, "NotFoundPage", {
      destinationBucket: this.bucket,
      destinationKeyPrefix: "_codaq",
      prune: false,
      sources: [s3deploy.Source.data("404.html", notFoundPage(config.publicSiteUrl))],
    });
  }
}

function notFoundPage(home: string) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>App not found</title></head>
<body style="font-family:system-ui,sans-serif;background:#0B0B0E;color:#B4B4BD;display:grid;place-items:center;height:100vh;margin:0">
<main style="text-align:center"><h1 style="color:#fff">App not found</h1><p>This app doesn't exist or was unpublished.</p>
<a style="color:#FF13F0" href="${home}">Build your own with Codaq</a></main></body></html>`;
}
