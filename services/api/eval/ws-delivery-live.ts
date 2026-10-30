/**
 * Does every server message reach the editor? No AI used: opens a real editor socket on a stage,
 * finds its connection id, and posts messages straight to it through API Gateway, the way the worker
 * does (lib/ws.sendTo): small, large (20-127 KB), over the limit (130 KB), and a burst. Reports what
 * arrived and what API Gateway answered.
 *   STACK=CodaqLab npx tsx eval/ws-delivery-live.ts
 */
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from "@aws-sdk/client-apigatewaymanagementapi";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqLab";
const h = new Harness(STACK);
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
await h.setup(1_000_000);
try {
  const sub = (h.snapshot() as { sub: string }).sub;
  const api = new ApiGatewayManagementApiClient({ endpoint: h.out.WsUrl!.replace(/^wss:/, "https:") });
  const sock = h.openSocket();
  const got: { n: number; size: number }[] = [];
  let closed: string | null = null;
  sock.onmessage = (e) => {
    const s = String(e.data);
    try {
      const m = JSON.parse(s);
      if (typeof m.n === "number") got.push({ n: m.n, size: s.length });
    } catch {
      got.push({ n: -1, size: s.length });
    }
  };
  sock.onclose = (e) => void (closed = `code ${e.code} ${e.reason}`);
  await new Promise<void>((r) => (sock.onopen = () => r()));
  await sleep(1500);
  const conns = await ddb.send(new QueryCommand({ TableName: h.out.TableName, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :p AND begins_with(GSI1SK, :c)", ExpressionAttributeValues: { ":p": `USER#${sub}`, ":c": "CONN#" } }));
  const connId = String(conns.Items?.at(-1)?.GSI1SK ?? "").replace(/^CONN#/, "");
  console.log("connection", connId, `(${conns.Items?.length} for this account)`);
  const post = async (n: number, bytes: number) => {
    const body = JSON.stringify({ type: "probe", n, pad: "x".repeat(Math.max(0, bytes - 40)) });
    try {
      await api.send(new PostToConnectionCommand({ ConnectionId: connId, Data: Buffer.from(body) }));
      return { n, bytes: body.length, api: "ok" };
    } catch (e) {
      return { n, bytes: body.length, api: (e as { name?: string }).name ?? "error" };
    }
  };
  const sent: { n: number; bytes: number; api: string }[] = [];
  const sizes = [1_000, 20_000, 33_000, 64_000, 100_000, 127_000, 131_000, 1_000];
  for (let i = 0; i < sizes.length; i++) sent.push(await post(i, sizes[i]!));
  // A burst like a busy task (40 events at once).
  sent.push(...(await Promise.all(Array.from({ length: 40 }, (_, k) => post(100 + k, 2_000)))));
  await sleep(4000);
  const arrived = new Set(got.map((g) => g.n));
  for (const s of sent.filter((s) => s.n < 100)) console.log(`  #${s.n} ${s.bytes} bytes: API ${s.api}, arrived ${arrived.has(s.n) ? "yes" : "NO"}`);
  const burst = sent.filter((s) => s.n >= 100);
  console.log(`  burst: ${burst.filter((s) => s.api === "ok").length}/40 accepted, ${burst.filter((s) => arrived.has(s.n)).length}/40 arrived; API errors: ${[...new Set(burst.filter((s) => s.api !== "ok").map((s) => s.api))].join(",") || "none"}`);
  console.log("  socket after test:", closed ?? "open");
  // Is the connection still usable after the too-large message?
  const after = await post(999, 500);
  await sleep(1500);
  console.log(`  after: API ${after.api}, arrived ${got.some((g) => g.n === 999) ? "yes" : "NO"}`);
  sock.close();
} finally {
  await h.teardown();
}
