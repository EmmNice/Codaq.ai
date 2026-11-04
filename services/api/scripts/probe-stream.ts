/**
 * Diagnostic: prints the event types and usage metadata Bedrock returns from ConverseStream.
 * Usage: npx tsx scripts/probe-stream.ts us.amazon.nova-pro-v1:0
 */
import { BedrockRuntimeClient, ConverseStreamCommand } from "@aws-sdk/client-bedrock-runtime";

const modelId = process.argv[2] ?? "us.amazon.nova-pro-v1:0";
const client = new BedrockRuntimeClient({});
const res = await client.send(
  new ConverseStreamCommand({
    modelId,
    system: [{ text: "Be brief." }],
    messages: [{ role: "user", content: [{ text: "Say hello in 5 words." }] }],
    inferenceConfig: { maxTokens: 50 },
  }),
);
for await (const ev of res.stream ?? []) {
  const kind = Object.keys(ev).filter((k) => (ev as Record<string, unknown>)[k] !== undefined);
  if (ev.metadata) console.log("metadata:", JSON.stringify(ev.metadata));
  else console.log("event:", kind.join(","));
}
