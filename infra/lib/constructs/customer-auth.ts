import { Duration, RemovalPolicy, aws_cognito as cognito, aws_iam as iam, aws_wafv2 as waf, type aws_dynamodb as dynamodb, type aws_secretsmanager as secrets } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName, ServiceFunction } from "../shared.js";

export interface CustomerAuthProps {
  config: StageConfig;
  table: dynamodb.ITableV2;
  appSecret: secrets.ISecret;
}

/**
 * Customer identity: Cognito user pool with FraudShield triggers and (optionally) AWS WAF.
 * Staff accounts are NOT here — see StaffAuth.
 */
export class CustomerAuth extends Construct {
  readonly userPool: cognito.UserPool;
  readonly webClient: cognito.UserPoolClient;
  /** Env vars + IAM statement for code that updates the WAF block list (null when WAF is off). */
  readonly wafEnvironment: Record<string, string>;
  readonly wafPolicy: iam.PolicyStatement | null;

  constructor(scope: Construct, id: string, props: CustomerAuthProps) {
    super(scope, id);
    const { config, table, appSecret } = props;

    const preSignUp = new ServiceFunction(this, "PreSignUp", { config, table, entry: "auth/triggers.ts", handler: "preSignUp" });
    const postConfirmation = new ServiceFunction(this, "PostConfirmation", { config, table, entry: "auth/triggers.ts", handler: "postConfirmation" });
    preSignUp.addEnvironment("APP_SECRET_ARN", appSecret.secretArn);
    appSecret.grantRead(preSignUp);

    this.userPool = new cognito.UserPool(this, "UserPool", {
      userPoolName: resourceName(config, "users"),
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true }, fullname: { required: false, mutable: true } },
      passwordPolicy: { minLength: 10, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: false },
      mfa: cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { otp: true, sms: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
      deletionProtection: config.retainData,
      removalPolicy: config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      userVerification: {
        emailSubject: "Your Codaq verification code",
        emailBody: "Welcome to Codaq! Your verification code is {####}",
        emailStyle: cognito.VerificationEmailStyle.CODE,
      },
      lambdaTriggers: { preSignUp, postConfirmation },
    });

    this.webClient = this.userPool.addClient("WebClient", {
      userPoolClientName: resourceName(config, "web"),
      authFlows: { userSrp: true },
      generateSecret: false,
      preventUserExistenceErrors: true,
      idTokenValidity: Duration.hours(1),
      accessTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
      enableTokenRevocation: true,
    });

    if (!config.enableWaf) {
      this.wafEnvironment = {};
      this.wafPolicy = null;
      return;
    }

    // FraudShield's IP block list is enforced at the edge by WAF; our API also checks the
    // DynamoDB block list, so blocking works even where WAF is disabled.
    const blockedIps = new waf.CfnIPSet(this, "BlockedIps", {
      name: resourceName(config, "blocked-ips"),
      scope: "REGIONAL",
      ipAddressVersion: "IPV4",
      addresses: [],
    });
    const rule = (name: string, priority: number, rest: Omit<waf.CfnWebACL.RuleProperty, "name" | "priority" | "visibilityConfig">) => ({
      name,
      priority,
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: name, sampledRequestsEnabled: true },
      ...rest,
    });
    const acl = new waf.CfnWebACL(this, "Waf", {
      name: resourceName(config, "auth"),
      scope: "REGIONAL",
      defaultAction: { allow: {} },
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: resourceName(config, "auth"), sampledRequestsEnabled: true },
      rules: [
        rule("BlockedIps", 0, { action: { block: {} }, statement: { ipSetReferenceStatement: { arn: blockedIps.attrArn } } }),
        rule("IpReputation", 1, {
          overrideAction: { none: {} },
          statement: { managedRuleGroupStatement: { vendorName: "AWS", name: "AWSManagedRulesAmazonIpReputationList" } },
        }),
        rule("RateLimitPerIp", 2, {
          action: { block: {} },
          statement: { rateBasedStatement: { limit: 300, aggregateKeyType: "IP", evaluationWindowSec: 300 } },
        }),
      ],
    });
    new waf.CfnWebACLAssociation(this, "WafAssociation", { resourceArn: this.userPool.userPoolArn, webAclArn: acl.attrArn });

    this.wafEnvironment = { WAF_IPSET_ID: blockedIps.attrId, WAF_IPSET_NAME: blockedIps.name! };
    this.wafPolicy = new iam.PolicyStatement({ actions: ["wafv2:GetIPSet", "wafv2:UpdateIPSet"], resources: [blockedIps.attrArn] });
  }
}
