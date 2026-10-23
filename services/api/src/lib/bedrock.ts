import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";

/** Shared Bedrock client. maxAttempts handles transient throttling; billing uses reported usage. */
export const bedrock = new BedrockRuntimeClient({ maxAttempts: 2 });
