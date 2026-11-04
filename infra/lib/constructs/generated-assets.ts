import { Duration, RemovalPolicy, aws_cloudfront as cloudfront, aws_cloudfront_origins as origins, aws_s3 as s3 } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName } from "../shared.js";

/**
 * Images the agent generates for user apps (capability "imageGeneration"): a private bucket behind
 * its own CDN, so URLs are permanent and work in the preview, published apps and external deploys.
 * Objects are content-addressed and immutable; nothing but images is ever written here.
 */
export class GeneratedAssets extends Construct {
  readonly bucket: s3.Bucket;
  readonly baseUrl: string;

  constructor(scope: Construct, id: string, config: StageConfig) {
    super(scope, id);
    this.bucket = new s3.Bucket(this, "Bucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !config.retainData,
    });
    const headers = new cloudfront.ResponseHeadersPolicy(this, "Headers", {
      responseHeadersPolicyName: resourceName(config, "assets-headers"),
      corsBehavior: { accessControlAllowOrigins: ["*"], accessControlAllowMethods: ["GET", "HEAD"], accessControlAllowHeaders: ["*"], accessControlAllowCredentials: false, originOverride: true },
      securityHeadersBehavior: {
        contentTypeOptions: { override: true },
        // Images and videos only: nothing served from here may run script, even if opened directly.
        // media-src lets the browser's own player show a video opened from its link.
        contentSecurityPolicy: { contentSecurityPolicy: "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox", override: true },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(730), includeSubdomains: true, override: true },
      },
    });
    const cdn = new cloudfront.Distribution(this, "Cdn", {
      comment: resourceName(config, "assets"),
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(this.bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
      },
    });
    this.baseUrl = `https://${cdn.distributionDomainName}`;
  }
}
