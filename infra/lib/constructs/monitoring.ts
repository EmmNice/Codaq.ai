import {
  Duration,
  RemovalPolicy,
  aws_cloudwatch as cw,
  aws_cloudwatch_actions as cwActions,
  aws_lambda as lambda,
  aws_logs as logs,
  aws_sns as sns,
  aws_sns_subscriptions as subs,
  aws_sqs as sqs,
} from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName } from "../shared.js";

export interface MonitoringProps {
  config: StageConfig;
  alerts: sns.Topic;
  /** Functions whose errors page on-call (≥1 error in 5 minutes). */
  erroring: Record<string, lambda.IFunction>;
  /** Log patterns that page on-call, by alarm id. */
  logAlarms: { id: string; logGroup: logs.ILogGroup; pattern: logs.IFilterPattern; description: string; value?: string; threshold?: number }[];
  /** Alarms on metrics the services publish themselves (Embedded Metric Format, namespace Codaq/<stage>). */
  metricAlarms?: { id: string; metricName: string; threshold: number; description: string }[];
  /** Invocations of this function mean a worker was stopped mid-task. */
  workerFailure: lambda.IFunction;
}

/**
 * Alert delivery and the alarms on top of the basic ones in codaq-stack.ts.
 *
 *  - Humans: email subscriptions from `alertEmails` (each must confirm once).
 *  - Machines: an SQS "delivery check" queue subscribed to the same topic, so the automated test
 *    (`infra/scripts/test-alerts.ts`) can prove an alarm really reaches the topic's subscribers.
 */
export class Monitoring extends Construct {
  readonly deliveryCheckQueue: sqs.Queue;

  constructor(scope: Construct, id: string, props: MonitoringProps) {
    super(scope, id);
    const { config, alerts } = props;

    for (const email of config.alertEmails) alerts.addSubscription(new subs.EmailSubscription(email));

    this.deliveryCheckQueue = new sqs.Queue(this, "DeliveryCheck", {
      queueName: resourceName(config, "alerts-delivery-check"),
      retentionPeriod: Duration.days(1),
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    alerts.addSubscription(new subs.SqsSubscription(this.deliveryCheckQueue, { rawMessageDelivery: true }));

    const action = new cwActions.SnsAction(alerts);
    const alarm = (alarmId: string, metric: cw.IMetric, threshold: number, description: string) => {
      const a = new cw.Alarm(this, alarmId, {
        alarmName: resourceName(config, alarmId.replace(/[A-Z]/g, (c, i) => (i ? "-" : "") + c.toLowerCase())),
        alarmDescription: description,
        metric,
        threshold,
        evaluationPeriods: 1,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      });
      a.addAlarmAction(action);
      a.addOkAction(action);
      return a;
    };

    for (const [name, fn] of Object.entries(props.erroring)) {
      alarm(`${name}Errors`, fn.metricErrors({ period: Duration.minutes(5), statistic: "Sum" }), 1, `${name} Lambda: errors in the last 5 minutes`);
    }
    alarm(
      "WorkerInterrupted",
      props.workerFailure.metricInvocations({ period: Duration.minutes(5), statistic: "Sum" }),
      1,
      "A generation worker was stopped mid-task (timeout or crash). Its reservation was settled at the metered amount.",
    );

    const namespace = `Codaq/${config.stage}`;
    for (const m of props.metricAlarms ?? []) {
      alarm(m.id, new cw.Metric({ namespace, metricName: m.metricName, period: Duration.minutes(5), statistic: "Sum" }), m.threshold, m.description);
    }
    for (const l of props.logAlarms) {
      const metricName = l.id;
      new logs.MetricFilter(this, `${l.id}Filter`, {
        logGroup: l.logGroup,
        filterPattern: l.pattern,
        metricNamespace: namespace,
        metricName,
        metricValue: l.value ?? "1",
      });
      alarm(l.id, new cw.Metric({ namespace, metricName, period: Duration.minutes(5), statistic: "Sum" }), l.threshold ?? 1, l.description);
    }
  }
}
