import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Aws, Duration, RemovalPolicy, aws_secretsmanager as secretsmanager, aws_cognito as cognito, aws_iam as iam, aws_kms as kms, aws_s3 as s3, aws_dynamodb as dynamodb, aws_lambda as lambda, aws_lambda_nodejs as nodejs, aws_logs as logs, custom_resources as cr } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../config/stages.js";

/** Region a stage calls Amazon Bedrock from (its own daily and per-minute limits). */
export const bedrockRegionOf = (config: StageConfig): string => config.bedrockRegion ?? Aws.REGION;

/**
 * Region part of the Bedrock inference-profile ARNs a stage's roles may call. A stage with its own
 * Bedrock Region may call profiles in any Region of this account: during a deploy the functions'
 * BEDROCK_REGION and their role's policy change at different moments, and a build running across
 * that window would get AccessDenied on every model call. Still
 * scoped to this account and to the listed models. Production (no bedrockRegion) is unchanged.
 */
export const bedrockProfileRegionOf = (config: StageConfig): string => (config.bedrockRegion ? "*" : Aws.REGION);

/**
 * Resolves an AWS-managed prefix list id (e.g. the S3 or DynamoDB gateway range) at deploy time,
 * so a security group can allow egress to it. CDK has no native lookup for managed lists.
 */
export class AwsManagedPrefixList extends Construct {
  readonly prefixListId: string;
  constructor(scope: Construct, id: string, name: string) {
    super(scope, id);
    const call = {
      service: "@aws-sdk/client-ec2",
      action: "DescribeManagedPrefixListsCommand",
      parameters: { Filters: [{ Name: "prefix-list-name", Values: [name] }] },
      physicalResourceId: cr.PhysicalResourceId.of(name),
    };
    const lookup = new cr.AwsCustomResource(this, "Lookup", {
      onCreate: call,
      onUpdate: call,
      policy: cr.AwsCustomResourcePolicy.fromSdkCalls({ resources: cr.AwsCustomResourcePolicy.ANY_RESOURCE }),
      installLatestAwsSdk: false,
    });
    this.prefixListId = lookup.getResponseField("PrefixLists.0.PrefixListId");
  }
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, "../..");
const SERVICE_SRC = path.join(REPO_ROOT, "services/api/src");

export const RETENTION: Record<StageConfig["logRetentionDays"], logs.RetentionDays> = {
  14: logs.RetentionDays.TWO_WEEKS,
  30: logs.RetentionDays.ONE_MONTH,
  90: logs.RetentionDays.THREE_MONTHS,
};

/** Naming helper so every physical resource is prefixed "codaq-<stage>-". */
export const resourceName = (config: StageConfig, suffix: string) => `codaq-${config.stage}-${suffix}`;

export interface ServiceFunctionProps {
  config: StageConfig;
  table: dynamodb.ITableV2;
  /** Path under services/api/src, e.g. "http/app.ts". */
  entry: string;
  handler: string;
  environment?: Record<string, string>;
  timeout?: Duration;
  memorySize?: number;
  /**
   * The function invokes itself in a long chain (the worker: each long-task part and each phase
   * starts the next one). Lambda's recursive loop detection otherwise drops the event after about
   * 16 calls in one chain (live, clinic acceptance 2026-10-31: Phase 4's next part was dropped as
   * RecursiveInvocation after 3 phases). The chain stays bounded by parts, phase retries and caps.
   */
  allowRecursion?: boolean;
}

/**
 * Standard Lambda for every Codaq service: Node 22 on ARM (cheaper), ESM bundle, source
 * maps, bounded log retention, and read/write access to the main table.
 */
export class ServiceFunction extends nodejs.NodejsFunction {
  constructor(scope: Construct, id: string, props: ServiceFunctionProps) {
    const functionName = resourceName(props.config, id.toLowerCase());
    super(scope, id, {
      functionName,
      entry: path.join(SERVICE_SRC, props.entry),
      handler: props.handler,
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: props.memorySize ?? 512,
      ...(props.allowRecursion ? { recursiveLoop: lambda.RecursiveLoop.ALLOW } : {}),
      timeout: props.timeout ?? Duration.seconds(15),
      logGroup: new logs.LogGroup(scope, `${id}Logs`, {
        logGroupName: `/aws/lambda/${functionName}`,
        retention: RETENTION[props.config.logRetentionDays],
        removalPolicy: RemovalPolicy.DESTROY,
      }),
      bundling: {
        format: nodejs.OutputFormat.ESM,
        target: "node22",
        minify: true,
        sourceMap: true,
        // Bundle our pinned AWS SDK instead of using the (older, unpinned) copy in the Lambda
        // runtime. Billing depends on exact Bedrock response parsing, so the version must be
        // the one we test against.
        externalModules: [],
        mainFields: ["module", "main"],
        banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
      },
      environment: {
        STAGE: props.config.stage,
        BEDROCK_REGION: bedrockRegionOf(props.config),
        SECURITY_DEFAULT_MODE: props.config.securityDefaultMode,
        // Comma list of enabled capabilities (infra/config/stages.ts); empty on dev/prod by default.
        CODAQ_CAPABILITIES: Object.entries(props.config.capabilities ?? {}).filter(([, on]) => on).map(([k]) => k).join(","),
        TABLE_NAME: props.table.tableName,
        SUPPORT_EMAIL: props.config.supportEmail,
        PUBLIC_SITE_URL: props.config.publicSiteUrl,
        // Daily AI spend caps: read by the worker (enforcement), the ledger (80% alerts) and the
        // admin API (console), so every function needs the same values.
        GLOBAL_DAILY_RAW_CAP_USD: String(props.config.globalDailyRawCapUsd),
        FREE_DAILY_RAW_CAP_USD: String(props.config.freeDailyRawCapUsd),
        GLOBAL_DAILY_RAW_CAP_CEILING_USD: String(props.config.globalDailyRawCapCeilingUsd),
        FREE_DAILY_RAW_CAP_CEILING_USD: String(props.config.freeDailyRawCapCeilingUsd),
        NODE_OPTIONS: "--enable-source-maps",
        ...props.environment,
      },
    });
    props.table.grantReadWriteData(this);
  }

  /** Adds several environment variables at once. */
  addEnvironments(vars: Record<string, string>) {
    for (const [k, v] of Object.entries(vars)) this.addEnvironment(k, v);
    return this;
  }
}

/**
 * What a function needs to delete projects and accounts (services/api/src/lib/deletion.ts):
 * take published apps offline, delete files and app databases (only this stage's, by tag),
 * rewrite the project's encrypted env, and remove the sign-in.
 */
export function grantDeletion(
  fn: lambda.Function,
  props: { config: StageConfig; projectsBucket: s3.IBucket; appsBucket: s3.IBucket; appsDistributionId: string; userSecretsKey: kms.IKey; userPool: cognito.IUserPool; appSecret: secretsmanager.ISecret },
) {
  props.projectsBucket.grantReadWrite(fn);
  props.projectsBucket.grantDelete(fn);
  props.appsBucket.grantRead(fn);
  props.appsBucket.grantDelete(fn);
  props.userSecretsKey.grantEncryptDecrypt(fn);
  fn.addEnvironment("BUCKET_NAME", props.projectsBucket.bucketName);
  fn.addEnvironment("APPS_BUCKET_NAME", props.appsBucket.bucketName);
  fn.addEnvironment("APPS_DISTRIBUTION_ID", props.appsDistributionId);
  fn.addEnvironment("SECRETS_KEY_ID", props.userSecretsKey.keyArn);
  fn.addEnvironment("USER_POOL_ID", props.userPool.userPoolId);
  fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["cloudfront:CreateInvalidation"], resources: [`arn:aws:cloudfront::${Aws.ACCOUNT_ID}:distribution/${props.appsDistributionId}`] }));
  // Close (disable, sign out, release the email), restore and finally delete the sign-in.
  fn.addToRolePolicy(
    new iam.PolicyStatement({
      actions: ["cognito-idp:AdminDeleteUser", "cognito-idp:AdminDisableUser", "cognito-idp:AdminEnableUser", "cognito-idp:AdminUserGlobalSignOut", "cognito-idp:AdminUpdateUserAttributes", "cognito-idp:AdminGetUser", "cognito-idp:ListUsers"],
      resources: [props.userPool.userPoolArn],
    }),
  );
  // Bachs key, to remove the saved card when an account is deleted.
  props.appSecret.grantRead(fn);
  fn.addEnvironment("APP_SECRET_ARN", props.appSecret.secretArn);
  fn.addToRolePolicy(
    new iam.PolicyStatement({
      actions: ["dsql:DeleteCluster", "dsql:GetCluster"],
      resources: [`arn:aws:dsql:${Aws.REGION}:${Aws.ACCOUNT_ID}:cluster/*`],
      conditions: { StringEquals: { "aws:ResourceTag/codaq-stage": props.config.stage } },
    }),
  );
}

/** Every Linux capability (for explicit drop lists: Fargate can only ADD SYS_PTRACE back). */
export const ALL_CAPABILITIES = [
  "AUDIT_CONTROL", "AUDIT_WRITE", "BLOCK_SUSPEND", "CHOWN", "DAC_OVERRIDE", "DAC_READ_SEARCH", "FOWNER", "FSETID", "IPC_LOCK", "IPC_OWNER", "KILL", "LEASE",
  "LINUX_IMMUTABLE", "MAC_ADMIN", "MAC_OVERRIDE", "MKNOD", "NET_ADMIN", "NET_BIND_SERVICE", "NET_BROADCAST", "NET_RAW", "SETFCAP", "SETGID", "SETPCAP", "SETUID",
  "SYS_ADMIN", "SYS_BOOT", "SYS_CHROOT", "SYS_MODULE", "SYS_NICE", "SYS_PACCT", "SYS_PTRACE", "SYS_RAWIO", "SYS_RESOURCE", "SYS_TIME", "SYS_TTY_CONFIG", "SYSLOG", "WAKE_ALARM",
] as const;

/** Removes the setuid bit from every binary in the image (so an unprivileged user can't become root via su & co). */
export const STRIP_SETUID = "find / -xdev -perm -4000 -type f -exec chmod u-s {} + 2>/dev/null || true";
