/**
 * End-to-end alert delivery test (C3).
 *
 *   STACK=CodaqDev npx tsx scripts/test-alerts.ts            # every codaq-<stage>-* alarm
 *   STACK=CodaqDev ALARMS=worker-errors npx tsx scripts/test-alerts.ts
 *
 * For each alarm: forces it into ALARM with a unique reason, waits until that exact notification
 * arrives on the SQS delivery-check queue (which is subscribed to the same SNS topic as the
 * on-call emails), then returns the alarm to its real state. Also prints every email
 * subscription's confirmation status — an unconfirmed email means a human is NOT being paged.
 * Exit code 1 if any alarm wasn't delivered within 90 s or no email subscription is confirmed.
 */
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";
import { CloudWatchClient, DescribeAlarmsCommand, SetAlarmStateCommand } from "@aws-sdk/client-cloudwatch";
import { ListSubscriptionsByTopicCommand, SNSClient } from "@aws-sdk/client-sns";
import { DeleteMessageCommand, PurgeQueueCommand, ReceiveMessageCommand, SQSClient } from "@aws-sdk/client-sqs";

const STACK = process.env.STACK ?? "CodaqDev";
const stage = STACK === "CodaqProd" ? "prod" : "dev";
const only = process.env.ALARMS?.split(",").map((s) => s.trim()).filter(Boolean);
const cw = new CloudWatchClient({ maxAttempts: 10 });
const sqs = new SQSClient({});
const sns = new SNSClient({});

const outputs = Object.fromEntries(
  ((await new CloudFormationClient({}).send(new DescribeStacksCommand({ StackName: STACK }))).Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey!, o.OutputValue!]),
);
const queueUrl = outputs.AlertsDeliveryCheckQueueUrl;
const topicArn = outputs.AlertsTopicArn;
if (!queueUrl || !topicArn) throw new Error(`${STACK} has no AlertsDeliveryCheckQueueUrl/AlertsTopicArn output — deploy the monitoring change first.`);

const alarms = [];
let next: string | undefined;
do {
  const r = await cw.send(new DescribeAlarmsCommand({ AlarmNamePrefix: `codaq-${stage}-`, NextToken: next }));
  alarms.push(...(r.MetricAlarms ?? []));
  next = r.NextToken;
} while (next);
const selected = alarms.filter((a) => !only || only.some((o) => a.AlarmName!.endsWith(o)));
await sqs.send(new PurgeQueueCommand({ QueueUrl: queueUrl })).catch(() => undefined); // at most once a minute
await new Promise((r) => setTimeout(r, 2_000));

const results: { alarm: string; delivered: boolean; seconds: number }[] = [];
for (const a of selected) {
  const runId = `delivery-test-${Date.now().toString(36)}`;
  const started = Date.now();
  // SNS notifies only on a state transition, so clear to OK first (ignore if already OK).
  await cw.send(new SetAlarmStateCommand({ AlarmName: a.AlarmName!, StateValue: "OK", StateReason: `${runId}: reset before test` })).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 1_000));
  await cw.send(new SetAlarmStateCommand({ AlarmName: a.AlarmName!, StateValue: "ALARM", StateReason: `${runId}: automated alert delivery test` }));
  let delivered = false;
  while (!delivered && Date.now() - started < 90_000) {
    const r = await sqs.send(new ReceiveMessageCommand({ QueueUrl: queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 10 }));
    for (const m of r.Messages ?? []) {
      if (m.Body?.includes(runId) && m.Body.includes(a.AlarmName!)) delivered = true;
      await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: m.ReceiptHandle! }));
    }
  }
  results.push({ alarm: a.AlarmName!, delivered, seconds: Math.round((Date.now() - started) / 1000) });
  // Back to OK; the next metric evaluation restores the real state if something is actually wrong.
  await cw.send(new SetAlarmStateCommand({ AlarmName: a.AlarmName!, StateValue: "OK", StateReason: `${runId}: test finished` }));
  await new Promise((r) => setTimeout(r, 1_500)); // CloudWatch SetAlarmState is rate-limited
}

const subsResp = await sns.send(new ListSubscriptionsByTopicCommand({ TopicArn: topicArn }));
const emails = (subsResp.Subscriptions ?? []).filter((s) => s.Protocol === "email").map((s) => ({ endpoint: s.Endpoint, confirmed: s.SubscriptionArn !== "PendingConfirmation" }));

console.table(results);
console.table(emails);
const failed = results.filter((r) => !r.delivered);
console.log(JSON.stringify({ stack: STACK, alarms: results.length, delivered: results.length - failed.length, failed: failed.map((f) => f.alarm), emailSubscriptions: emails }));
if (failed.length || !emails.some((e) => e.confirmed)) process.exit(1);
