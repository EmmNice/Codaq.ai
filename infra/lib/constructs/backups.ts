import { Duration, NestedStack, RemovalPolicy, Stack, aws_backup as backup, aws_events as events, aws_iam as iam, custom_resources as cr, type aws_dynamodb as dynamodb, type aws_s3 as s3 } from "aws-cdk-lib";
import type { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName } from "../shared.js";

/** The second Region that holds copies of every backup (a Region-wide outage or a deleted vault). */
export const BACKUP_COPY_REGION = "us-west-2";
const vaultName = (config: StageConfig) => resourceName(config, "backups");
const copyVaultName = (config: StageConfig) => resourceName(config, "backups-copy");

export interface BackupsProps {
  config: StageConfig;
  table: dynamodb.ITableV2;
  /** Buckets with versioning on (AWS Backup requires it for S3). */
  buckets: s3.IBucket[];
}

/**
 * Backups of everything that can't be rebuilt, with AWS Backup, on top of DynamoDB point-in-time
 * recovery (35 days, any second):
 *   - the main table (accounts, credit, projects' metadata, ledger),
 *   - project files (S3, production),
 *   - every app database (Aurora DSQL clusters tagged codaq-stage=<stage>).
 * Daily (kept 35 days), weekly (kept 13 weeks) and monthly (kept 13 months); daily and monthly
 * recovery points are copied to us-west-2. Production vaults are locked for 7 days so a backup
 * can't be deleted by mistake. Cognito sign-ins can't be backed up; the prod pool has deletion
 * protection instead.
 */
export class Backups extends NestedStack {
  constructor(scope: Construct, id: string, props: BackupsProps) {
    super(scope, id);
    const { config } = props;
    const vault = new backup.BackupVault(this, "Vault", {
      backupVaultName: vaultName(config),
      removalPolicy: config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      ...(config.retainData ? { lockConfiguration: { minRetention: Duration.days(7) } } : {}),
    });
    // The copy vault lives in another Region: created with an API call (no second CDK environment).
    // It is never deleted with the stack, so copies survive even if this stack is removed.
    const copyName = copyVaultName(config);
    const createCopy = new cr.AwsCustomResource(this, "CopyVaultResource", {
      onCreate: {
        service: "Backup",
        action: "createBackupVault",
        region: BACKUP_COPY_REGION,
        parameters: { BackupVaultName: copyName },
        physicalResourceId: cr.PhysicalResourceId.of(`${BACKUP_COPY_REGION}:${copyName}`),
        ignoreErrorCodesMatching: "AlreadyExistsException",
      },
      policy: cr.AwsCustomResourcePolicy.fromStatements([
        new iam.PolicyStatement({ actions: ["backup:CreateBackupVault", "backup:PutBackupVaultLockConfiguration", "backup-storage:MountCapsule", "kms:CreateGrant", "kms:GenerateDataKey", "kms:Decrypt", "kms:RetireGrant", "kms:DescribeKey"], resources: ["*"] }),
      ]),
      installLatestAwsSdk: false,
    });
    if (config.retainData) {
      new cr.AwsCustomResource(this, "CopyVaultLock", {
        onCreate: {
          service: "Backup",
          action: "putBackupVaultLockConfiguration",
          region: BACKUP_COPY_REGION,
          parameters: { BackupVaultName: copyName, MinRetentionDays: 7 },
          physicalResourceId: cr.PhysicalResourceId.of(`${copyName}-lock`),
        },
        policy: cr.AwsCustomResourcePolicy.fromStatements([new iam.PolicyStatement({ actions: ["backup:PutBackupVaultLockConfiguration"], resources: ["*"] })]),
        installLatestAwsSdk: false,
      }).node.addDependency(createCopy);
    }
    const copyVault = backup.BackupVault.fromBackupVaultArn(this, "CopyVault", `arn:aws:backup:${BACKUP_COPY_REGION}:${Stack.of(this).account}:backup-vault:${copyName}`);

    const plan = new backup.BackupPlan(this, "Plan", {
      backupPlanName: resourceName(config, "backup-plan"),
      backupVault: vault,
      backupPlanRules: [
        new backup.BackupPlanRule({
          ruleName: "Daily",
          scheduleExpression: events.Schedule.cron({ hour: "3", minute: "0" }),
          startWindow: Duration.hours(1),
          completionWindow: Duration.hours(8),
          deleteAfter: Duration.days(35),
          copyActions: [{ destinationBackupVault: copyVault, deleteAfter: Duration.days(35) }],
        }),
        new backup.BackupPlanRule({
          ruleName: "Weekly",
          scheduleExpression: events.Schedule.cron({ weekDay: "SUN", hour: "4", minute: "0" }),
          startWindow: Duration.hours(1),
          completionWindow: Duration.hours(8),
          deleteAfter: Duration.days(91),
        }),
        new backup.BackupPlanRule({
          ruleName: "Monthly",
          scheduleExpression: events.Schedule.cron({ day: "1", hour: "5", minute: "0" }),
          startWindow: Duration.hours(1),
          completionWindow: Duration.hours(8),
          deleteAfter: Duration.days(395),
          copyActions: [{ destinationBackupVault: copyVault, deleteAfter: Duration.days(395) }],
        }),
      ],
    });

    plan.node.addDependency(createCopy);

    const role = new iam.Role(this, "Role", {
      assumedBy: new iam.ServicePrincipal("backup.amazonaws.com"),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName("service-role/AWSBackupServiceRolePolicyForBackup"),
        iam.ManagedPolicy.fromAwsManagedPolicyName("service-role/AWSBackupServiceRolePolicyForRestores"),
        iam.ManagedPolicy.fromAwsManagedPolicyName("AWSBackupServiceRolePolicyForS3Backup"),
        iam.ManagedPolicy.fromAwsManagedPolicyName("AWSBackupServiceRolePolicyForS3Restore"),
      ],
    });
    plan.addSelection("Data", {
      backupSelectionName: resourceName(config, "data"),
      role,
      resources: [backup.BackupResource.fromArn(props.table.tableArn), ...props.buckets.map((b) => backup.BackupResource.fromArn(b.bucketArn))],
    });
    // App databases are created at run time; they are picked up by their stage tag.
    plan.addSelection("AppDatabases", {
      backupSelectionName: resourceName(config, "app-databases"),
      role,
      resources: [backup.BackupResource.fromTag("codaq-stage", config.stage)],
    });
  }
}
