/**
 * The one place Codaq calls a text or code model. Callers use generate() and stream() and don't
 * know which provider answers. Every call produces one usage record.
 */
import { bedrockProvider } from "./bedrock.js";
import type { ModelRequest, ModelResponse, Provider, StreamEvent, Usage } from "./types.js";

export * from "./types.js";
export { ModelError, type ModelErrorKind } from "./errors.js";
export { byokModelProvider } from "./byok.js";

export interface UsageRecord {
  provider: string;
  model: string;
  purpose: string;
  /** Absent when the call failed or was stopped before the provider reported tokens. */
  usage?: Usage;
  ok: boolean;
}

type Recorder = (record: UsageRecord) => void;

const logRecord: Recorder = (record) => console.log(JSON.stringify({ event: "MODEL_USAGE", ...record }));
let recorder: Recorder = logRecord;

/** Where usage records go (default: one structured log line). Call with nothing to reset. */
export function setUsageRecorder(next: Recorder = logRecord): void {
  recorder = next;
}

let standard: Provider | undefined;
const defaultProvider = () => (standard ??= bedrockProvider());

/** Recording must never fail a model call. */
function record(entry: UsageRecord): void {
  try {
    recorder(entry);
  } catch (e) {
    console.warn("usage record failed", e);
  }
}

export async function generate(request: ModelRequest, provider: Provider = defaultProvider()): Promise<ModelResponse> {
  const base = { provider: provider.name, model: request.model.id, purpose: request.purpose };
  let response: ModelResponse;
  try {
    response = await provider.generate(request);
  } catch (e) {
    record({ ...base, ok: false });
    throw e;
  }
  record({ ...base, ok: true, ...(response.usage ? { usage: response.usage } : {}) });
  return response;
}

export async function stream(request: ModelRequest, provider: Provider = defaultProvider()): Promise<AsyncIterable<StreamEvent>> {
  const base = { provider: provider.name, model: request.model.id, purpose: request.purpose };
  let source: AsyncIterable<StreamEvent>;
  try {
    source = await provider.stream(request);
  } catch (e) {
    record({ ...base, ok: false });
    throw e;
  }
  return (async function* () {
    let usage: Usage | undefined;
    let failed = false;
    try {
      for await (const ev of source) {
        if (ev.type === "usage") usage = ev.usage;
        yield ev;
      }
    } catch (e) {
      failed = true;
      throw e;
    } finally {
      // Also runs when the caller stops reading early (Stop, or the balance ran out).
      record({ ...base, ok: !failed, ...(usage ? { usage } : {}) });
    }
  })();
}
