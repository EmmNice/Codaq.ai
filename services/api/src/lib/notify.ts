import { PublishCommand, SNSClient } from "@aws-sdk/client-sns";

const sns = new SNSClient({});

/**
 * Best-effort staff notification via the CloudWatch/ops alert SNS topic (email to on-call staff).
 * Never throws: a notification failure must not fail the action that triggered it. In-panel
 * visibility (pending lists, audit log) is the source of truth; this is the push channel.
 */
export async function notifyStaff(subject: string, message: string): Promise<void> {
  const TopicArn = process.env.ALERT_TOPIC_ARN;
  if (!TopicArn) return;
  try {
    await sns.send(new PublishCommand({ TopicArn, Subject: subject.replace(/[^\x20-\x7e]/g, "-").slice(0, 100), Message: message.slice(0, 4000) }));
  } catch (e) {
    console.warn("notifyStaff failed", e);
  }
}
