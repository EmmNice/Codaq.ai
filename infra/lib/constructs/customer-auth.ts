import { Duration, RemovalPolicy, Stack, aws_cognito as cognito, aws_iam as iam, aws_wafv2 as waf, type aws_dynamodb as dynamodb, type aws_secretsmanager as secrets } from "aws-cdk-lib";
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
 * Staff accounts are NOT here; see StaffAuth.
 */
export class CustomerAuth extends Construct {
  readonly userPool: cognito.UserPool;
  readonly webClient: cognito.UserPoolClient;
  /** Sign-up triggers that send branded email (welcome, codes); wired to SES by the stack. */
  readonly emailTriggers: ServiceFunction[];
  readonly securityTriggers: ServiceFunction[];
  /** Env vars + IAM statement for code that updates the WAF block list (null when WAF is off). */
  readonly wafEnvironment: Record<string, string>;
  readonly wafPolicy: iam.PolicyStatement | null;

  constructor(scope: Construct, id: string, props: CustomerAuthProps) {
    super(scope, id);
    const { config, table, appSecret } = props;

    const preSignUp = new ServiceFunction(this, "PreSignUp", { config, table, entry: "auth/triggers.ts", handler: "preSignUp" });
    const postConfirmation = new ServiceFunction(this, "PostConfirmation", { config, table, entry: "auth/triggers.ts", handler: "postConfirmation" });
    const customMessage = new ServiceFunction(this, "CustomMessage", { config, table, entry: "auth/triggers.ts", handler: "customMessage" });
    // Sign-in protection without IPs (Cognito doesn't pass them to triggers on ESSENTIALS):
    // per-account attempt throttling and a platform-wide credential-stuffing alert.
    const preAuthentication = new ServiceFunction(this, "PreAuthentication", { config, table, entry: "auth/triggers.ts", handler: "preAuthentication" });
    const postAuthentication = new ServiceFunction(this, "PostAuthentication", { config, table, entry: "auth/triggers.ts", handler: "postAuthentication" });
    this.emailTriggers = [postConfirmation, customMessage];
    /** Triggers that publish security alerts (wired to the alert topic by the stack). */
    this.securityTriggers = [preAuthentication, customMessage];
    preSignUp.addEnvironment("APP_SECRET_ARN", appSecret.secretArn);
    // Post-confirmation deletes a just-confirmed duplicate account (one account per email). A
    // pool-ARN reference here would be circular (the pool references this function), so the
    // grant is scoped to user pools in this account/region and to the one action.
    const { region, account } = Stack.of(this);
    postConfirmation.addToRolePolicy(
      new iam.PolicyStatement({ actions: ["cognito-idp:AdminDeleteUser"], resources: [`arn:aws:cognito-idp:${region}:${account}:userpool/*`] }),
    );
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
      featurePlan: config.cognitoThreatProtection === "off" ? cognito.FeaturePlan.ESSENTIALS : cognito.FeaturePlan.PLUS,
      ...(config.cognitoThreatProtection === "off"
        ? {}
        : { standardThreatProtectionMode: config.cognitoThreatProtection === "enforce" ? cognito.StandardThreatProtectionMode.FULL_FUNCTION : cognito.StandardThreatProtectionMode.AUDIT_ONLY }),
      deletionProtection: config.retainData,
      removalPolicy: config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      userVerification: {
        emailSubject: "Your Codaq verification code",
        emailBody: "Welcome to Codaq! Your verification code is {####}",
        emailStyle: cognito.VerificationEmailStyle.CODE,
      },
      // The email is the account identity: a change would only apply after it is verified, and
      // the custom-message trigger refuses to send that verification (see auth/triggers.ts).
      keepOriginal: { email: true },
      lambdaTriggers: { preSignUp, postConfirmation, customMessage, preAuthentication, postAuthentication },
    });

    // Threat protection actions, chosen so real people are never locked out:
    //  - leaked passwords can't be chosen at sign-up or on a password change (they pick another);
    //    existing sign-ins with one aren't blocked, they're recorded for staff,
    //  - a medium/high-risk sign-in (unusual IP, device or location) asks for the account's MFA
    //    code when the customer has MFA; otherwise it's allowed and recorded.
    // In "audit" mode Cognito records the risk but takes none of these actions.
    if (config.cognitoThreatProtection !== "off") {
      new cognito.CfnUserPoolRiskConfigurationAttachment(this, "ThreatProtection", {
        userPoolId: this.userPool.userPoolId,
        clientId: "ALL",
        compromisedCredentialsRiskConfiguration: { eventFilter: ["SIGN_UP", "PASSWORD_CHANGE"], actions: { eventAction: "BLOCK" } },
        accountTakeoverRiskConfiguration: {
          actions: {
            lowAction: { eventAction: "NO_ACTION", notify: false },
            mediumAction: { eventAction: "MFA_IF_CONFIGURED", notify: false },
            // A high-risk sign-in (stolen password from a new device, a known attack source) is
            // refused outright when the account has no MFA to challenge with.
            highAction: { eventAction: "BLOCK", notify: true },
          },
        },
      });
    }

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
    // IPv6 addresses need their own set (an IPV4 set rejects "/128" entries).
    const blockedIps6 = new waf.CfnIPSet(this, "BlockedIps6", {
      name: resourceName(config, "blocked-ips6"),
      scope: "REGIONAL",
      ipAddressVersion: "IPV6",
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
        rule("BlockedIps6", 3, { action: { block: {} }, statement: { ipSetReferenceStatement: { arn: blockedIps6.attrArn } } }),
      ],
    });
    new waf.CfnWebACLAssociation(this, "WafAssociation", { resourceArn: this.userPool.userPoolArn, webAclArn: acl.attrArn });

    this.wafEnvironment = { WAF_IPSET_ID: blockedIps.attrId, WAF_IPSET_NAME: blockedIps.name!, WAF_IPSET6_ID: blockedIps6.attrId, WAF_IPSET6_NAME: blockedIps6.name! };
    this.wafPolicy = new iam.PolicyStatement({ actions: ["wafv2:GetIPSet", "wafv2:UpdateIPSet"], resources: [blockedIps.attrArn, blockedIps6.attrArn] });
  }
}
