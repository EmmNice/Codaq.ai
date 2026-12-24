// Cross-checks the staff console's Overview and Billing figures against raw table data.
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";

const stage = process.env.STAGE!;
const { overview } = await import("../src/admin/operations.js");
const { billing } = await import("../src/admin/platform.js");
const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "us-east-1" }));
const items: Record<string, any>[] = [];
let k: Record<string, any> | undefined;
do {
  const r = await db.send(new ScanCommand({ TableName: `codaq-${stage}-main`, ExclusiveStartKey: k }));
  items.push(...(r.Items ?? []));
  k = r.LastEvaluatedKey;
} while (k);
const profiles = items.filter((i) => i.SK === "PROFILE" && String(i.PK).startsWith("USER#"));
const noIndex = profiles.filter((p) => p.GSI2PK !== "USERS");
const rawBalance = profiles.reduce((s, p) => s + Number(p.balanceMicro ?? 0), 0);
const openFraud = items.filter((i) => i.PK === "FRAUD" && i.status === "OPEN").length;
const activeRuns = items.filter((i) => i.GSI1PK === "RUN#ACTIVE").length;

const o = await overview();
const b = await billing(undefined);
const row = (name: string, shown: unknown, raw: unknown) => console.log(`${shown === raw ? "MATCH" : "DIFF "} ${name}: console=${JSON.stringify(shown)} raw=${JSON.stringify(raw)}`);
row("customers (existing accounts)", o.users.total, profiles.length);
row("customer credit outstanding (µ$)", b.credits.outstandingCreditMicro, rawBalance);
row("overview unused credit (µ$)", o.ai.outstandingCreditMicro, rawBalance);
row("open fraud alerts", o.health.openFraudAlerts, openFraud);
row("active runs", o.health.activeRuns, activeRuns);
console.log("profiles missing the USERS index:", noIndex.length, noIndex.map((p) => p.email).slice(0, 5));
console.log("alarms read:", o.health.alarms.length, "unavailable:", o.health.alarmsUnavailable, "firing:", o.health.alarms.filter((a) => a.state === "ALARM").map((a) => a.name));
console.log("ever signed up:", o.users.everSignedUp, "closing:", o.users.closing, "by plan:", JSON.stringify(o.users.byPlan));
console.log("30d AWS cost $", (o.ai.last30dRawMicro / 1e6).toFixed(4), "charged $", (o.ai.last30dChargedMicro / 1e6).toFixed(4), "free-plan $", (o.ai.last30dFreeRawMicro / 1e6).toFixed(4));
console.log("failed tasks 30d:", o.agent.modelErrors30d, JSON.stringify(o.agent.errors30d), "free agent refusals:", o.agent.agentRefusedFree30d);
