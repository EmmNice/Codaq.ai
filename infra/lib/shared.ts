import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Duration, RemovalPolicy, aws_dynamodb as dynamodb, aws_lambda as lambda, aws_lambda_nodejs as nodejs, aws_logs as logs } from "aws-cdk-lib";
import type { Construct } from "constructs";
import type { StageConfig } from "../config/stages.js";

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
        // Comma list of enabled capabilities (infra/config/stages.ts); empty on dev/prod by default.
        CODAQ_CAPABILITIES: Object.entries(props.config.capabilities ?? {}).filter(([, on]) => on).map(([k]) => k).join(","),
        TABLE_NAME: props.table.tableName,
        SUPPORT_EMAIL: props.config.supportEmail,
        PUBLIC_SITE_URL: props.config.publicSiteUrl,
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
