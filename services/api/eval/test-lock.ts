/**
 * One live test suite at a time per stage.
 *
 * Every live suite (eval, visual audit, quality, e2e) signs up through the SES mailbox simulator,
 * and all of those addresses canonicalize to the same email, so FraudShield allows only one such
 * account at a time. Each suite's setup deletes leftover simulator accounts first. Without this
 * lock, a second suite started from another shell deletes the first suite's account while its
 * builds are still running ("Profile missing at settle", 2026-10-23).
 *
 * The lock is a lease on one DynamoDB item, renewed every minute while the suite runs and
 * released at teardown. A crashed suite's lease expires after LEASE_MS.
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const KEY = { PK: "TESTLOCK", SK: "SES_SIMULATOR" };
/** A long acceptance test driven in steps across shells can hold a longer lease (TEST_LOCK_LEASE_MS). */
export const LEASE_MS = Number(process.env.TEST_LOCK_LEASE_MS ?? 5 * 60_000);

export class TestLock {
  readonly owner: string;
  private timer: NodeJS.Timeout | null = null;

  /** `owner`: continue holding a lock an earlier process took (regression runner hand-off). */
  constructor(
    private readonly table: string,
    private readonly label: string,
    owner?: string,
  ) {
    this.owner = owner || `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  private put(now: number) {
    return ddb.send(
      new PutCommand({
        TableName: this.table,
        Item: { ...KEY, owner: this.owner, label: this.label, expiresAt: now + LEASE_MS, ttl: Math.floor((now + LEASE_MS) / 1000) + 3600 },
        ConditionExpression: "attribute_not_exists(PK) OR expiresAt < :now OR #o = :me",
        ExpressionAttributeNames: { "#o": "owner" },
        ExpressionAttributeValues: { ":now": now, ":me": this.owner },
      }),
    );
  }

  /** Waits (up to waitMs) for any other live suite to finish, then holds the lock until release(). */
  async acquire(waitMs = 45 * 60_000): Promise<void> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      try {
        await this.put(Date.now());
        break;
      } catch (e) {
        if ((e as { name?: string }).name !== "ConditionalCheckFailedException") throw e;
        if (Date.now() > deadline) throw new Error(`Another live test suite holds the test-account lock on ${this.table}; try again later.`);
        await new Promise((r) => setTimeout(r, 15_000));
      }
    }
    this.timer = setInterval(() => void this.put(Date.now()).catch((e) => console.error("test lock renewal failed", e)), 60_000);
    this.timer.unref();
  }

  async release(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await ddb
      .send(new DeleteCommand({ TableName: this.table, Key: KEY, ConditionExpression: "#o = :me", ExpressionAttributeNames: { "#o": "owner" }, ExpressionAttributeValues: { ":me": this.owner } }))
      .catch(() => undefined);
  }
}
