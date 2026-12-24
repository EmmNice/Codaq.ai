import { Aws, CfnOutput, Duration, NestedStack, aws_iam as iam, aws_lambda as lambda, aws_lambda_event_sources as sources, aws_sqs as sqs, custom_resources as cr, type aws_dynamodb as dynamodb, type aws_secretsmanager as secrets } from "aws-cdk-lib";
import type { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName, ServiceFunction } from "../shared.js";

export interface OutreachProps {
  config: StageConfig;
  table: dynamodb.ITableV2;
  appSecret: secrets.ISecret;
  staffPoolId: string;
  /** EMAIL_* (the configuration set used when a sender is on the platform's own domain). */
  emailEnv: Record<string, string>;
  /** Origins allowed to call the unsubscribe endpoint (the Codaq site). */
  siteOrigins: string[];
  /** The address the Codaq site is served on (links in outreach emails). */
  siteUrl: string;
}

/** Queue name (the admin API builds the URL from it, so the parent stack needs no reference). */
export const outreachQueueName = (config: StageConfig) => resourceName(config, "outreach");

/**
 * Outreach: the queue and worker behind Console → Outreach, the public one-click unsubscribe
 * endpoint, and the GROWTH_ADMIN staff group. A nested stack (the parent is at CloudFormation's
 * 500-resource limit), so the group is created by API call rather than as a parent resource.
 */
export class Outreach extends NestedStack {
  readonly unsubscribeUrl: string;

  constructor(scope: Construct, id: string, props: OutreachProps) {
    super(scope, id);
    const { config } = props;
    const dlq = new sqs.Queue(this, "Dlq", { queueName: `${outreachQueueName(config)}-dlq`, retentionPeriod: Duration.days(14), enforceSSL: true });
    const queue = new sqs.Queue(this, "Queue", {
      queueName: outreachQueueName(config),
      visibilityTimeout: Duration.minutes(6),
      retentionPeriod: Duration.days(4),
      enforceSSL: true,
      deadLetterQueue: { queue: dlq, maxReceiveCount: 4 },
    });

    const env = { ...props.emailEnv, APP_SECRET_ARN: props.appSecret.secretArn, OUTREACH_ACCOUNT_ID: Aws.ACCOUNT_ID, OUTREACH_QUEUE_NAME: queue.queueName, OUTREACH_SITE_URL: props.siteUrl };
    // Public one-click unsubscribe (mail apps POST here; the Codaq site's /unsubscribe page too).
    const unsub = new ServiceFunction(this, "OutreachUnsub", { config, table: props.table, entry: "jobs/outreach.ts", handler: "main", timeout: Duration.seconds(10), environment: env });
    props.appSecret.grantRead(unsub);
    const url = unsub.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE, cors: { allowedOrigins: props.siteOrigins, allowedMethods: [lambda.HttpMethod.GET, lambda.HttpMethod.POST], allowedHeaders: ["content-type"], maxAge: Duration.hours(1) } });
    this.unsubscribeUrl = url.url;

    const worker = new ServiceFunction(this, "OutreachWorker", {
      config,
      table: props.table,
      entry: "jobs/outreach.ts",
      handler: "main",
      timeout: Duration.minutes(1),
      environment: { ...env, OUTREACH_UNSUBSCRIBE_URL: url.url },
    });
    props.appSecret.grantRead(worker);
    queue.grantSendMessages(worker);
    worker.addToRolePolicy(new iam.PolicyStatement({ actions: ["ses:SendEmail"], resources: [`arn:aws:ses:${Aws.REGION}:${Aws.ACCOUNT_ID}:identity/*`, `arn:aws:ses:${Aws.REGION}:${Aws.ACCOUNT_ID}:configuration-set/*`] }));
    worker.addToRolePolicy(new iam.PolicyStatement({ actions: ["ses:GetEmailIdentity"], resources: ["*"] }));
    // Ten at a time, two workers at most: well under the mail service's sending rate, and a slow
    // provider can't pile up thousands of concurrent sends.
    worker.addEventSource(new sources.SqsEventSource(queue, { batchSize: 10, reportBatchItemFailures: true, maxConcurrency: 2 }));

    // The GROWTH_ADMIN staff group (packages/core admin-roles: outreach and read access).
    const group = { UserPoolId: props.staffPoolId, GroupName: "GROWTH_ADMIN", Description: "Outreach: personal emails to customers, with read access to customers and dashboards" };
    new cr.AwsCustomResource(this, "GrowthGroup", {
      onCreate: { service: "CognitoIdentityServiceProvider", action: "createGroup", parameters: group, physicalResourceId: cr.PhysicalResourceId.of(`growth-admin-${config.stage}`), ignoreErrorCodesMatching: "GroupExistsException" },
      policy: cr.AwsCustomResourcePolicy.fromStatements([new iam.PolicyStatement({ actions: ["cognito-idp:CreateGroup"], resources: [`arn:aws:cognito-idp:${Aws.REGION}:${Aws.ACCOUNT_ID}:userpool/${props.staffPoolId}`] })]),
      installLatestAwsSdk: false,
    });
    new CfnOutput(this, "UnsubscribeUrl", { value: url.url });
  }

  /** What the admin API needs to queue campaigns and check/test senders. */
  grantAdmin(fn: iam.IGrantable & { addEnvironment(k: string, v: string): unknown }, config: StageConfig, siteUrl: string) {
    fn.addEnvironment("OUTREACH_SITE_URL", siteUrl);
    fn.addEnvironment("OUTREACH_ACCOUNT_ID", Aws.ACCOUNT_ID);
    fn.addEnvironment("OUTREACH_QUEUE_NAME", outreachQueueName(config));
    const p = fn.grantPrincipal;
    p.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ["sqs:SendMessage"], resources: [`arn:aws:sqs:${Aws.REGION}:${Aws.ACCOUNT_ID}:${outreachQueueName(config)}`] }));
    p.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ["ses:GetEmailIdentity"], resources: ["*"] }));
    p.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ["ses:SendEmail"], resources: [`arn:aws:ses:${Aws.REGION}:${Aws.ACCOUNT_ID}:identity/*`] }));
  }
}
