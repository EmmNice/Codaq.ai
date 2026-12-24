import { Aws, Duration, NestedStack, aws_cloudwatch as cw, aws_cloudwatch_actions as cwActions, aws_sns as sns } from "aws-cdk-lib";
import type { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName } from "../shared.js";

/**
 * Error and throttle alarms for the money and support functions and the scheduled jobs, which had
 * none. A nested stack inside another nested stack: the parent stack is at CloudFormation's
 * 500-resource limit (a hard limit AWS doesn't raise), and this adds nothing to it.
 *
 * It takes no parameters from the parent: functions are named codaq-<stage>-<name> (ServiceFunction)
 * and so is the alerts topic, so metrics and the topic are built from names.
 */
export class JobAlarms extends NestedStack {
  constructor(scope: Construct, id: string, props: { config: StageConfig }) {
    super(scope, id);
    const { config } = props;
    const topic = sns.Topic.fromTopicArn(this, "Alerts", `arn:aws:sns:${Aws.REGION}:${Aws.ACCOUNT_ID}:${resourceName(config, "alerts")}`);
    const action = new cwActions.SnsAction(topic);
    const metric = (fn: string, metricName: "Errors" | "Throttles", period: Duration) =>
      new cw.Metric({ namespace: "AWS/Lambda", metricName, dimensionsMap: { FunctionName: resourceName(config, fn) }, period, statistic: "Sum" });
    const alarm = (name: string, m: cw.Metric, threshold: number, description: string) => {
      const a = new cw.Alarm(this, name, {
        alarmName: resourceName(config, name),
        alarmDescription: description,
        metric: m,
        threshold,
        evaluationPeriods: 1,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      });
      a.addAlarmAction(action);
      a.addOkAction(action);
    };

    // Customer-facing: a few failures in 5 minutes, or any throttling.
    const api: [fn: string, label: string, errors: number][] = [
      ["billing", "Billing API (checkout, plans, top-ups)", 3],
      ["billingwebhook", "Payment webhook (payments may not be credited)", 1],
      ["assistant", "Support assistant and contact form", 3],
      ["support", "Support tickets and live chat", 3],
    ];
    for (const [fn, label, errors] of api) {
      alarm(`${fn}-errors`, metric(fn, "Errors", Duration.minutes(5)), errors, `${label}: ${errors}+ errors in 5 minutes.`);
      alarm(`${fn}-throttles`, metric(fn, "Throttles", Duration.minutes(5)), 1, `${label}: requests throttled (Lambda concurrency).`);
    }

    // Scheduled jobs: any failed run. Each job is safe to re-run and runs again on its schedule.
    const jobs: [fn: string, label: string, period: Duration][] = [
      ["renewals", "Plan renewals (hourly): renewals may be late", Duration.hours(1)],
      ["dbusage", "Database usage charges (daily)", Duration.hours(6)],
      ["accountpurge", "Account deletion purge (hourly)", Duration.hours(1)],
      ["modelaccess", "Model availability check (hourly)", Duration.hours(1)],
      ["weeklyrecap", "Weekly recap emails", Duration.hours(6)],
      ["securityrescan", "Weekly security rescan", Duration.hours(6)],
    ];
    for (const [fn, label, period] of jobs) {
      alarm(`${fn}-job-errors`, metric(fn, "Errors", period), 1, `${label} failed. Logs: /aws/lambda/${resourceName(config, fn)}.`);
      alarm(`${fn}-job-throttles`, metric(fn, "Throttles", period), 1, `${label} was throttled and didn't run.`);
    }

    // Account-wide Lambda concurrency. Every stage shares one account (and its 1,000 limit), so only
    // prod creates this alarm. Normal peak is about 14; above 200 is most likely a runaway worker chain.
    if (config.stage === "prod") {
      const a = new cw.Alarm(this, "account-lambda-concurrency", {
        alarmName: resourceName(config, "account-lambda-concurrency"),
        alarmDescription: "Lambda concurrency across the whole account is above 200 (normal peak is about 14). Possible runaway loop: check the codaq-*-worker functions.",
        metric: new cw.Metric({ namespace: "AWS/Lambda", metricName: "ConcurrentExecutions", period: Duration.minutes(1), statistic: "Maximum" }),
        threshold: 200,
        evaluationPeriods: 3,
        datapointsToAlarm: 2,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_THRESHOLD,
      });
      a.addAlarmAction(action);
      a.addOkAction(action);
    }
  }
}
