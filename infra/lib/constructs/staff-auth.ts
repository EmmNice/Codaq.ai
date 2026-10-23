import { Duration, RemovalPolicy, aws_cognito as cognito } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName } from "../shared.js";

/** Staff roles, mirrored in services/api/src/admin/rbac.ts. */
export const STAFF_ROLES = {
  VIEWER: "Read-only access to dashboards, users, fraud alerts",
  SUPPORT: "Viewer + suspend/reactivate accounts, small credit adjustments, resolve fraud alerts",
  ADMIN: "Full access including bans, plan overrides, large adjustments and the audit log",
} as const;

/**
 * Staff identity for the Codaq Console — a separate user pool from customers.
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
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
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
      refreshTokenValidity: Duration.hours(12),
      enableTokenRevocation: true,
    });

    for (const [role, description] of Object.entries(STAFF_ROLES)) {
      new cognito.CfnUserPoolGroup(this, `Role${role}`, { userPoolId: this.userPool.userPoolId, groupName: role, description });
    }
  }
}
