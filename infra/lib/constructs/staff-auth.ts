import { Duration, RemovalPolicy, aws_cognito as cognito } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName } from "../shared.js";

/**
 * Staff roles (Cognito groups), mirrored in packages/core/src/admin-roles.ts (ROLE_PERMISSIONS).
 * The seven enterprise roles plus three legacy roles kept for backward compatibility.
 */
export const STAFF_ROLES = {
  SUPER_ADMIN: "Full control, including inviting admins, assigning roles and revoking access",
  TECHNICAL_ADMIN: "Runtime, projects/deployments, logs and platform (technical) settings",
  AI_OPERATIONS_ADMIN: "AI operations, agent monitoring, evals and generation logs",
  BILLING_FINANCE_ADMIN: "Billing, plans, credit adjustments and Four-Eyes credit allocation",
  CUSTOMER_SUPPORT_ADMIN: "Customer accounts, runs, fraud resolution and support operations",
  SECURITY_COMPLIANCE_ADMIN: "FraudShield, IP blocking, audit log and compliance review",
  ANALYTICS_ADMIN: "Read-only dashboards across the platform",
  VIEWER: "Legacy: read-only dashboards, users, fraud alerts",
  SUPPORT: "Legacy: customer support operations",
  ADMIN: "Legacy: full access (treated as Super Admin)",
} as const;

/**
 * Staff identity for the Codaq Console, in a separate user pool from customers.
 *   - No self sign-up: staff are invited by an operator (see docs/OPERATIONS.md).
 *   - MFA (authenticator app) is mandatory.
 *   - Stronger password policy and short sessions.
 */
export class StaffAuth extends Construct {
  readonly userPool: cognito.UserPool;
  readonly consoleClient: cognito.UserPoolClient;

  constructor(scope: Construct, id: string, config: StageConfig) {
    super(scope, id);

    this.userPool = new cognito.UserPool(this, "StaffPool", {
      userPoolName: resourceName(config, "staff"),
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: false }, fullname: { required: false, mutable: true } },
      passwordPolicy: {
        minLength: 14,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
        tempPasswordValidity: Duration.days(3),
      },
      mfa: cognito.Mfa.REQUIRED,
      mfaSecondFactor: { otp: true, sms: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      // Plus: Cognito blocks sign-ins that look like credential stuffing or come from leaked
      // passwords (threat protection, enforced). A handful of staff accounts costs cents.
      featurePlan: cognito.FeaturePlan.PLUS,
      standardThreatProtectionMode: cognito.StandardThreatProtectionMode.FULL_FUNCTION,
      deletionProtection: config.retainData,
      removalPolicy: config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      userInvitation: {
        emailSubject: "Your Codaq Console account",
        emailBody:
          "You've been given access to the Codaq Console.<br>Username: {username}<br>Temporary password: {####}<br>You'll be asked to set a new password and an authenticator app on first sign-in.",
      },
    });

    this.consoleClient = this.userPool.addClient("ConsoleClient", {
      userPoolClientName: resourceName(config, "console"),
      authFlows: { userSrp: true },
      generateSecret: false,
      preventUserExistenceErrors: true,
      idTokenValidity: Duration.minutes(30),
      accessTokenValidity: Duration.minutes(30),
      refreshTokenValidity: Duration.hours(8),
      enableTokenRevocation: true,
    });

    for (const [role, description] of Object.entries(STAFF_ROLES)) {
      new cognito.CfnUserPoolGroup(this, `Role${role}`, { userPoolId: this.userPool.userPoolId, groupName: role, description });
    }
  }
}
