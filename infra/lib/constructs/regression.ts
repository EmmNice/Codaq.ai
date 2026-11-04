import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { Aws, Duration, NestedStack, aws_events as events, aws_events_targets as targets, aws_iam as iam, custom_resources as cr, type aws_dynamodb as dynamodb, type aws_sns as sns } from "aws-cdk-lib";
import type { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { REPO_ROOT, resourceName, ServiceFunction } from "../shared.js";

export interface RegressionProps {
  config: StageConfig;
  table: dynamodb.ITableV2;
  userPoolArn: string;
  alerts: sns.ITopic;
  /** The stack whose outputs the eval harness reads and whose updates count as deploys. */
  rootStackName: string;
}

/** The regression runner's function name (the admin API starts runs by name, avoiding a cycle). */
export const regressionFunctionName = (config: StageConfig) => resourceName(config, "regression");

/** Hash of the code the agent runs on: a deploy that changes none of it doesn't start a run. */
function codeHash(): string {
  const h = createHash("sha256");
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === "node_modules" || name === "dist" || name === "results") continue;
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|json|md)$/.test(name) && !/\.test\.ts$/.test(name)) h.update(p.slice(REPO_ROOT.length)).update(readFileSync(p));
    }
  };
  for (const d of ["services/api/src", "services/api/eval", "packages/core/src"]) walk(path.join(REPO_ROOT, d));
  return h.digest("hex").slice(0, 16);
}

/**
 * Automatic regression runs of the recorded agent tasks (services/api/src/jobs/regression.ts):
 * after each deploy that changed the code, on a timer, and from the Console. A nested stack:
 * the parent stack is at CloudFormation's 500-resource limit, so this sits inside another nested
 * stack (adding it to the parent directly would be resource 501).
 */
export class Regression extends NestedStack {
  readonly fn: ServiceFunction;

  constructor(scope: Construct, id: string, props: RegressionProps) {
    super(scope, id);
    const { config } = props;
    const fn = (this.fn = new ServiceFunction(this, "Regression", {
      config,
      table: props.table,
      entry: "jobs/regression.ts",
      handler: "main",
      timeout: Duration.minutes(15),
      memorySize: 1024,
      environment: { STACK_NAME: props.rootStackName, ALERT_TOPIC_ARN: props.alerts.topicArn },
    }));
    // A failed run is recorded by the runner itself; an automatic retry would start a second one.
    fn.configureAsyncInvoke({ retryAttempts: 0 });
    props.alerts.grantPublish(fn);
    fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["cloudformation:DescribeStacks"], resources: [`arn:aws:cloudformation:${Aws.REGION}:${Aws.ACCOUNT_ID}:stack/${props.rootStackName}/*`] }));
    // The eval harness's throwaway test account (SES-simulator addresses only, see eval/harness.ts).
    fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["cognito-idp:ListUsers", "cognito-idp:AdminConfirmSignUp", "cognito-idp:AdminDeleteUser"], resources: [props.userPoolArn] }));
    // Hand-off to a fresh invocation before the 15-minute limit.
    fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [`arn:aws:lambda:${Aws.REGION}:${Aws.ACCOUNT_ID}:function:${regressionFunctionName(config)}`] }));

    // Hourly tick: starts scheduled runs when due (the Console sets how often) and resumes a run
    // whose worker stopped.
    new events.Rule(this, "Tick", { schedule: events.Schedule.rate(Duration.hours(1)), targets: [new targets.LambdaFunction(fn, { event: events.RuleTargetInput.fromObject({ source: "tick" }), retryAttempts: 0 })] });

    // After each deploy: one asynchronous call; the runner waits for the stack update to finish.
    const hash = codeHash();
    const call: cr.AwsSdkCall = {
      service: "Lambda",
      action: "invoke",
      parameters: { FunctionName: fn.functionName, InvocationType: "Event", Payload: JSON.stringify({ source: "deploy", codeHash: hash }) },
      physicalResourceId: cr.PhysicalResourceId.of(`regression-deploy-${config.stage}`),
    };
    new cr.AwsCustomResource(this, "AfterDeploy", {
      onCreate: call,
      onUpdate: call,
      policy: cr.AwsCustomResourcePolicy.fromStatements([new iam.PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [fn.functionArn] })]),
      installLatestAwsSdk: false,
    });
  }
}
