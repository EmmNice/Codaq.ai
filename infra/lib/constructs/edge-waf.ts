import { aws_wafv2 as waf } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName } from "../shared.js";

/**
 * Web ACL for the CloudFront distributions (site, staff console and its /v1 admin API, published
 * apps). API Gateway HTTP and WebSocket APIs can't take a web ACL; they have their own throttles,
 * JWT authorizers and per-account rate limits in the handlers.
 *
 * Only rules that don't need tuning per app: known-bad IPs and inputs, and a per-IP rate limit.
 * The common rule set is left out on purpose: its body-size and XSS rules block ordinary app
 * traffic (form posts, rich text) on published apps.
 */
export class EdgeWaf extends Construct {
  readonly arn: string;

  constructor(scope: Construct, id: string, config: StageConfig) {
    super(scope, id);
    const visibility = (name: string) => ({ cloudWatchMetricsEnabled: true, metricName: `${resourceName(config, "edge")}-${name}`, sampledRequestsEnabled: true });
    const managed = (name: string, priority: number): waf.CfnWebACL.RuleProperty => ({
      name,
      priority,
      overrideAction: { none: {} },
      statement: { managedRuleGroupStatement: { vendorName: "AWS", name } },
      visibilityConfig: visibility(name),
    });
    const acl = new waf.CfnWebACL(this, "Acl", {
      name: resourceName(config, "edge"),
      scope: "CLOUDFRONT",
      defaultAction: { allow: {} },
      visibilityConfig: visibility("all"),
      rules: [
        managed("AWSManagedRulesAmazonIpReputationList", 0),
        managed("AWSManagedRulesKnownBadInputsRuleSet", 1),
        {
          name: "RatePerIp",
          priority: 2,
          action: { block: {} },
          // Requests per 5 minutes from one address: well above a busy editor or a shared office.
          statement: { rateBasedStatement: { limit: 3000, aggregateKeyType: "IP" } },
          visibilityConfig: visibility("rate"),
        },
      ],
    });
    this.arn = acl.attrArn;
  }
}
