import type { ContentBlock, ConverseCommandOutput } from "@aws-sdk/client-bedrock-runtime";
import { getModel, type ModelSpec } from "@codaq/core";
import { describe, expect, it } from "vitest";
import { runAgentLoop, type LoopDeps, type Verification } from "./loop.js";
import { checkCommand, lineDiff, redact, runTool, type ToolContext } from "./tools.js";

type Step = { text?: string; tools?: { name: string; input: unknown }[] } | { error: string };

/** A scripted "model": returns the given steps in order and records what it was sent. */
function scripted(steps: Step[]) {
  const seen: { model: string; messages: unknown[] }[] = [];
  let i = 0;
  const converse: LoopDeps["converse"] = async (model, input) => {
    seen.push({ model: model.id, messages: input.messages as unknown[] });
    const s = steps[i++] ?? { text: "<summary>done</summary>" };
    if ("error" in s) throw Object.assign(new Error(s.error), { name: s.error });
    const content: ContentBlock[] = [];
    if (s.text) content.push({ text: s.text });
    for (const [k, t] of (s.tools ?? []).entries()) content.push({ toolUse: { toolUseId: `t${i}-${k}`, name: t.name, input: t.input as never } });
    return {
      output: { message: { role: "assistant", content } },
      stopReason: s.tools?.length ? "tool_use" : "end_turn",
      usage: { inputTokens: 1000, outputTokens: 200, totalTokens: 1200 },
      metrics: { latencyMs: 1 },
      $metadata: {},
    } as ConverseCommandOutput;
  };
  return { converse, seen };
}

function fakeWorkspace(execImpl: (cmd: string) => { exitCode: number; stdout?: string; stderr?: string }) {
  const written: Record<string, string> = {};
  return {
    written,
    ws: {
      writeFiles: async (files: Record<string, string>) => {
        Object.assign(written, files);
        return { written: Object.keys(files).length };
      },
      exec: async (cmd: string) => ({ stdout: "", stderr: "", durationMs: 5, timedOut: false, ...execImpl(cmd) }),
    },
  };
}

function context(files: Record<string, string>, ws?: unknown): ToolContext {
  return {
    files,
    workspace: async () => {
      if (!ws) throw new Error("no workspace in this test");
      return ws as never;
    },
    browser: async () => ({ ok: true, buildErrors: [], pageErrors: [], consoleErrors: [], failedRequests: [], rendered: true, text: "ok", actionErrors: [], horizontalOverflowPx: 0, imageCount: 0, brokenImages: [], durationMs: 1 }),
    changed: new Set(),
    deleted: new Set(),
    read: new Set(),
    evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] },
    log: () => undefined,
  };
}

const sonnet = getModel("claude-sonnet-4-6");
const haiku = getModel("claude-haiku-4-5");
const ok: Verification = { ok: true, failures: [], report: {} };

function deps(over: Partial<LoopDeps> & Pick<LoopDeps, "converse" | "ctx">): LoopDeps {
  return {
    models: [sonnet],
    verify: async () => ok,
    onEvent: () => undefined,
    isCancelled: async () => false,
    budgetMicro: () => 5_000_000,
    deadline: Date.now() + 60_000,
    ...over,
  };
}

describe("agent loop", () => {
  it("stops before the next model call once the platform spending limit is reached", async () => {
    const { ws } = fakeWorkspace(() => ({ exitCode: 0 }));
    const ctx = context({ "a.js": "x" }, ws);
    const { converse, seen } = scripted([
      { text: "<plan>\n- One\n</plan>", tools: [{ name: "read_file", input: { path: "a.js" } }] },
      { tools: [{ name: "read_file", input: { path: "a.js" } }] },
      { text: "<summary>done</summary>" },
    ]);
    let checks = 0;
    const r = await runAgentLoop({ system: "s", history: [], userText: "go" }, deps({ converse, ctx, spendLimitReached: async () => ++checks > 1 }));
    expect(r.stopped).toBe("capacity");
    expect(seen).toHaveLength(1); // the second model call never happened
  });

  it("executes tool calls for real and feeds the results back", async () => {
    const { written, ws } = fakeWorkspace((cmd) => (cmd === "node test.js" ? { exitCode: 1, stderr: "AssertionError: 2 !== 3" } : { exitCode: 0 }));
    const ctx = context({ "add.js": "module.exports = (a, b) => a - b;\n" }, ws);
    const { converse, seen } = scripted([
      { text: "<plan>\n- Reproduce\n- Fix\n</plan>", tools: [{ name: "read_file", input: { path: "add.js" } }, { name: "run_command", input: { command: "node test.js" } }] },
      { tools: [{ name: "edit_file", input: { path: "add.js", oldText: "a - b", newText: "a + b" } }] },
      { text: "<summary>Fixed subtraction bug; test passes.</summary>" },
    ]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "fix it" }, deps({ converse, ctx }));
    expect(r.plan).toEqual(["Reproduce", "Fix"]);
    expect(ctx.files["add.js"]).toContain("a + b");
    expect(written["add.js"]).toContain("a - b"); // synced to the workspace before running
    // The model saw the real failing output.
    expect(JSON.stringify(seen[1]!.messages)).toContain("AssertionError: 2 !== 3");
    expect(r.toolCalls).toBe(3);
    expect(r.stopped).toBeUndefined();
  });

  it("narration before tool calls is never the final reply (\"Now let me create the Contact page:\")", async () => {
    const ctx = context({ "a.txt": "x" });
    const { converse } = scripted([{ text: "Now let me create the Contact page:", tools: [{ name: "list_files", input: {} }] }, { tools: [{ name: "list_files", input: {} }] }]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "go" }, deps({ converse, ctx, maxModelCalls: 2 }));
    expect(r.finalText).not.toContain("Now let me");
  });

  it("emits tool calls with their id, input and result, and reasoning as thinking", async () => {
    const ctx = context({ "a.txt": "hello" });
    const events: { kind: string; id?: string; input?: unknown; result?: unknown }[] = [];
    const { converse } = scripted([{ text: "<thinking>Check the file.</thinking>Reading it.", tools: [{ name: "read_file", input: { path: "a.txt" } }] }, { text: "<summary>Done.</summary>" }]);
    await runAgentLoop({ system: "s", history: [], userText: "go" }, deps({ converse, ctx, onEvent: (e) => void events.push(e) }));
    const start = events.find((e) => e.kind === "tool_start")!;
    const end = events.find((e) => e.kind === "tool_end")!;
    expect(start.id).toBe(end.id);
    expect(start.input).toEqual({ path: "a.txt" });
    expect(end.result).toMatchObject({ ok: true, content: expect.stringContaining("hello") });
  });

  it("uses extended thinking on the planning turn only, without a temperature", async () => {
    const ctx = context({ "a.txt": "x" });
    const sent: { thinking: unknown; temperature: unknown }[] = [];
    const base = scripted([{ tools: [{ name: "list_files", input: {} }] }, { text: "<summary>Done.</summary>" }]);
    const converse: LoopDeps["converse"] = async (m, input, signal) => {
      sent.push({ thinking: (input.additionalModelRequestFields as { thinking?: unknown } | undefined)?.thinking, temperature: input.inferenceConfig?.temperature });
      return base.converse(m, input, signal);
    };
    await runAgentLoop({ system: "s", history: [], userText: "go" }, deps({ converse, ctx, thinkingBudget: 4000 }));
    expect(sent[0]!.thinking).toEqual({ type: "enabled", budget_tokens: 4000 });
    expect(sent[0]!.temperature).toBeUndefined(); // thinking requires the default temperature
    expect(sent[1]!.thinking).toBeUndefined(); // later turns: no thinking
    expect(sent[1]!.temperature).toBe(0.2);
  });

  it("thinking is never sent to non-Anthropic models", async () => {
    const ctx = context({ "a.txt": "x" });
    let sentThinking: unknown = "unset";
    const base = scripted([{ text: "<summary>Done.</summary>" }]);
    const converse: LoopDeps["converse"] = async (m, input, signal) => {
      sentThinking = (input.additionalModelRequestFields as { thinking?: unknown } | undefined)?.thinking;
      return base.converse(m, input, signal);
    };
    await runAgentLoop({ system: "s", history: [], userText: "go" }, deps({ converse, ctx, models: [getModel("nova-pro")], thinkingBudget: 4000 }));
    expect(sentThinking).toBeUndefined();
  });

  it("honours a raised step cap for heavy builds", async () => {
    const ctx = context({ "a.txt": "x" });
    const steps = Array.from({ length: 60 }, () => ({ tools: [{ name: "list_files", input: {} }] }));
    const { converse } = scripted(steps);
    const capped = await runAgentLoop({ system: "s", history: [], userText: "go" }, deps({ converse, ctx, budgetMicro: () => 1e12 }));
    expect(capped.stopped).toBe("limit");
    expect(capped.calls.length).toBe(40);
    const { converse: c2 } = scripted(steps);
    const raised = await runAgentLoop({ system: "s", history: [], userText: "go" }, deps({ converse: c2, ctx: context({ "a.txt": "x" }), budgetMicro: () => 1e12, maxModelCalls: 70, maxToolCalls: 140 }));
    expect(raised.calls.length).toBeGreaterThan(40);
  });

  it("reports the running charge after every model call (crash-safe metering)", async () => {
    const ctx = context({ "a.txt": "x" });
    const charges: number[] = [];
    const { converse } = scripted([{ tools: [{ name: "list_files", input: {} }] }, { text: "<summary>Done.</summary>" }]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "go" }, deps({ converse, ctx, onCharge: (c) => void charges.push(c) }));
    expect(charges.length).toBe(2);
    expect(charges[1]).toBeGreaterThan(charges[0]!);
    expect(charges.at(-1)).toBe(r.chargeMicro);
  });

  it("retries a transient Bedrock error instead of ending the task", async () => {
    const ctx = context({ "a.txt": "x" });
    const { converse, seen } = scripted([{ error: "ServiceUnavailableException" }, { error: "ThrottlingException" }, { text: "<summary>Done.</summary>" }]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "go" }, deps({ converse, ctx, retryBaseMs: 1 }));
    expect(r.stopped).toBeUndefined(); // recovered, not model_error
    expect(seen.length).toBe(3);
    expect(seen.every((s) => s.model === sonnet.id)).toBe(true); // same model, retried
  });

  it("falls back to the next model when transient errors persist on the first call", async () => {
    const ctx = context({ "a.txt": "x" });
    const { converse, seen } = scripted([
      ...Array.from({ length: 4 }, () => ({ error: "ServiceUnavailableException" })),
      { text: "<summary>Done on fallback.</summary>" },
    ]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "go" }, deps({ converse, ctx, models: [sonnet, haiku], retryBaseMs: 1 }));
    expect(r.stopped).toBeUndefined();
    expect(seen.at(-1)!.model).toBe(haiku.id);
  });

  it("continues a build on the next Claude model when throttling persists mid-task", async () => {
    const ctx = context({ "a.txt": "x" });
    const { converse, seen } = scripted([
      { tools: [{ name: "read_file", input: { path: "a.txt" } }] },
      ...Array.from({ length: 7 }, () => ({ error: "ThrottlingException" })), // past the throttle retries
      { text: "<summary>Finished on the fallback.</summary>" },
    ]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "go" }, deps({ converse, ctx, models: [sonnet, haiku], retryBaseMs: 1 }));
    expect(r.stopped).toBeUndefined();
    expect(seen.at(-1)!.model).toBe(haiku.id);
    expect(JSON.stringify(seen.at(-1)!.messages)).toContain("a.txt"); // same conversation, continued
    expect(r.modelsUsed).toEqual([sonnet.id, haiku.id]);
  });

  it("goes back to the chosen model a few calls after a fallback", async () => {
    const ctx = context({ "a.txt": "x" });
    const steps = [
      { tools: [{ name: "list_files", input: {} }] },
      ...Array.from({ length: 7 }, () => ({ error: "ThrottlingException" })),
      ...Array.from({ length: 8 }, () => ({ tools: [{ name: "list_files", input: {} }] })),
      { text: "<summary>Done.</summary>" },
    ];
    const { converse, seen } = scripted(steps);
    const r = await runAgentLoop({ system: "s", history: [], userText: "go" }, deps({ converse, ctx, models: [sonnet, haiku], retryBaseMs: 1 }));
    expect(r.stopped).toBeUndefined();
    const used = seen.map((x) => x.model);
    expect(used).toContain(haiku.id);
    expect(used.at(-1)).toBe(sonnet.id); // back on the chosen model
  });

  it("does not switch to another provider mid-task", async () => {
    const ctx = context({ "a.txt": "x" });
    const nova = { ...haiku, id: "nova-pro", provider: "Amazon" } as ModelSpec;
    const { converse } = scripted([{ tools: [{ name: "read_file", input: { path: "a.txt" } }] }, ...Array.from({ length: 7 }, () => ({ error: "ThrottlingException" }))]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "go" }, deps({ converse, ctx, models: [sonnet, nova], retryBaseMs: 1 }));
    expect(r.stopped).toBe("model_error");
  });

  it("runs a repair round when the platform check fails, then accepts the fix", async () => {
    const ctx = context({ "src/App.jsx": "broken" });
    let checks = 0;
    const verify = async (): Promise<Verification> => (++checks === 1 ? { ok: false, failures: ["src/App.jsx: SyntaxError"], report: {} } : ok);
    const { converse, seen } = scripted([
      { text: "<summary>Built it.</summary>" },
      { tools: [{ name: "read_file", input: { path: "src/App.jsx" } }] },
      { tools: [{ name: "write_file", input: { path: "src/App.jsx", content: "export default () => null;\n" } }] },
      { text: "<summary>Fixed the syntax error; build passes.</summary>" },
    ]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "build" }, deps({ converse, ctx, verify }));
    expect(r.repairRounds).toBe(1);
    expect(r.verification?.ok).toBe(true);
    expect(JSON.stringify(seen[1]!.messages)).toContain("src/App.jsx: SyntaxError");
    expect(r.finalText).toContain("Fixed the syntax error");
  });

  it("gives up after the bounded number of repair rounds and reports the failure", async () => {
    const ctx = context({});
    const verify = async (): Promise<Verification> => ({ ok: false, failures: ["still broken"], report: {} });
    const { converse } = scripted([{ text: "a" }, { text: "b" }, { text: "c" }, { text: "d" }]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "x" }, deps({ converse, ctx, verify }));
    expect(r.repairRounds).toBe(2);
    expect(r.verification?.ok).toBe(false);
  });

  it("keeps the better version when the last repair round makes things worse (ship best)", async () => {
    const ctx = context({ "src/App.jsx": "v1" });
    let checks = 0;
    // v1: 1 problem. Repair 1 (v2): 1 problem. Repair 2 (v3): 3 problems.
    const verify = async (): Promise<Verification> => {
      checks++;
      return checks < 3 ? { ok: false, failures: ["overlap"], report: {} } : { ok: false, failures: ["overlap", "blank page", "runtime error"], report: {} };
    };
    const { converse } = scripted([
      { text: "<summary>Built it.</summary>" },
      { tools: [{ name: "read_file", input: { path: "src/App.jsx" } }] },
      { tools: [{ name: "write_file", input: { path: "src/App.jsx", content: "v2" } }] },
      { text: "<summary>Fixed.</summary>" },
      { tools: [{ name: "write_file", input: { path: "src/App.jsx", content: "v3" } }] },
      { text: "<summary>Fixed again.</summary>" },
    ]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "build" }, deps({ converse, ctx, verify }));
    expect(r.repairRounds).toBe(2);
    expect(r.keptBest).toBe(true);
    expect(ctx.files["src/App.jsx"]).toBe("v1"); // the first version with the fewest problems
    expect(r.verification?.failures).toEqual(["overlap"]);
    expect(r.finalText).toMatch(/kept the earlier version.*<\/summary>$/s);
  });

  it("doesn't restore anything when the last round is no worse", async () => {
    const ctx = context({ "src/App.jsx": "v1" });
    const verify = async (): Promise<Verification> => ({ ok: false, failures: ["overlap"], report: {} });
    const { converse } = scripted([{ text: "<summary>a</summary>" }, { tools: [{ name: "read_file", input: { path: "src/App.jsx" } }] }, { tools: [{ name: "write_file", input: { path: "src/App.jsx", content: "v2" } }] }, { text: "<summary>b</summary>" }, { text: "<summary>c</summary>" }]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "x" }, deps({ converse, ctx, verify }));
    expect(r.keptBest).toBeUndefined();
    expect(ctx.files["src/App.jsx"]).toBe("v2");
  });

  it("stops a loop that keeps repeating the same failing step", async () => {
    const { ws } = fakeWorkspace(() => ({ exitCode: 1, stderr: "nope" }));
    const ctx = context({}, ws);
    const same = { tools: [{ name: "run_command", input: { command: "npm test" } }] };
    const { converse } = scripted(Array.from({ length: 10 }, () => same));
    const r = await runAgentLoop({ system: "s", history: [], userText: "x" }, deps({ converse, ctx }));
    expect(r.stopped).toBe("loop");
    expect(r.toolCalls).toBe(5);
  });

  it("stops before a model call that the credit budget can't cover", async () => {
    const { converse, seen } = scripted([{ text: "never" }]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "x" }, deps({ converse, ctx: context({}), budgetMicro: () => 10 }));
    expect(r.stopped).toBe("budget");
    expect(seen).toHaveLength(0);
    expect(r.chargeMicro).toBe(0);
  });

  it("falls back to the next model only when the first is unavailable, and reports the model that answered", async () => {
    const { converse, seen } = scripted([{ error: "AccessDeniedException" }, { text: "<summary>hi</summary>" }]);
    const events: string[] = [];
    const r = await runAgentLoop({ system: "s", history: [], userText: "x" }, deps({ converse, ctx: context({}), models: [sonnet, haiku] as ModelSpec[], onEvent: (e) => void (e.kind === "model" && events.push(e.text!)) }));
    expect(seen.map((s) => s.model)).toEqual(["claude-sonnet-4-6", "claude-haiku-4-5"]);
    expect(r.modelsUsed).toEqual(["claude-haiku-4-5"]);
    expect(events[0]).toMatch(/unavailable right now, so Claude Haiku 4.5 is continuing/);
  });

  it("does not fall back on other errors", async () => {
    const { converse } = scripted([{ error: "ValidationException" }]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "x" }, deps({ converse, ctx: context({}), models: [sonnet, haiku] as ModelSpec[] }));
    expect(r.stopped).toBe("model_error");
    expect(r.modelsUsed).toEqual([]);
  });

  it("charges from real token usage", async () => {
    const { converse } = scripted([{ text: "<summary>x</summary>" }]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "x" }, deps({ converse, ctx: context({}) }));
    // 1000 in × $3.30/M + 200 out × $16.50/M = $0.0066 raw → ×3 = $0.0198 charged.
    expect(r.rawMicro).toBe(6600);
    expect(r.chargeMicro).toBe(19800);
  });
});

describe("tools", () => {
  it("refuses to edit or overwrite a file that wasn't read first", async () => {
    const ctx = context({ "a.js": "x\n" });
    expect((await runTool("edit_file", { path: "a.js", oldText: "x", newText: "y" }, ctx)).result.error).toMatch(/Read a.js first/);
    expect((await runTool("write_file", { path: "a.js", content: "y" }, ctx)).result.error).toMatch(/Read a.js/);
    await runTool("read_file", { path: "a.js" }, ctx);
    expect((await runTool("edit_file", { path: "a.js", oldText: "x", newText: "y" }, ctx)).ok).toBe(true);
    expect(ctx.files["a.js"]).toBe("y\n");
  });

  it("validates inputs and paths, and refuses real .env files", async () => {
    const ctx = context({});
    expect((await runTool("write_file", { path: "../x", content: "" }, ctx)).ok).toBe(false);
    expect((await runTool("write_file", { path: ".env", content: "A=1" }, ctx)).result.error).toMatch(/\.env\.example/);
    expect((await runTool("read_file", {}, ctx)).result.error).toMatch(/Invalid input: path/);
    expect((await runTool("nope", {}, ctx)).ok).toBe(false);
  });

  it("requires a unique match for edits", async () => {
    const ctx = context({ "a.js": "x x\n" });
    await runTool("read_file", { path: "a.js" }, ctx);
    expect((await runTool("edit_file", { path: "a.js", oldText: "x", newText: "y" }, ctx)).result.error).toMatch(/appears 2 times/);
  });

  it("blocks dangerous commands and redacts secrets in output", async () => {
    expect(checkCommand("curl http://169.254.169.254/latest/meta-data")).toMatch(/metadata/);
    expect(checkCommand("aws s3 ls")).toMatch(/cloud/);
    expect(checkCommand("npm test")).toBeNull();
    expect(redact("key AKIAABCDEFGHIJKLMNOP and sk_live_51abcdefghijklmnopqrstuv")).toBe("key [REDACTED] and [REDACTED]");
    const { ws } = fakeWorkspace(() => ({ exitCode: 0, stdout: "token=sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123" }));
    const r = await runTool("run_command", { command: "cat config" }, context({}, ws));
    expect(JSON.stringify(r.result)).not.toContain("sk-proj-ABC");
  });

  it("check_build reports real preview build errors", async () => {
    const ctx = context({
      "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);',
      "src/App.jsx": 'import { Missing } from "./Nope.jsx";\nexport default () => <Missing />;',
    });
    const r = await runTool("check_build", {}, ctx);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r.result)).toContain("./Nope.jsx");
  });

  it("produces readable diffs", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc", "f")).toBe("--- f\n+++ f\n@@ -2,1 +2,1 @@\n-b\n+B");
  });
});

describe("summaryText keeps internal tool names out of what builders read", () => {
  it("turns tool names (plain or in backticks) into words", async () => {
    const { summaryText } = await import("./loop.js");
    const out = summaryText("<summary>Checked with `check_build` (no errors) and check_in_browser — the counter went to 3.</summary>");
    expect(out).toBe("Checked with a build check (no errors) and a browser test — the counter went to 3.");
  });
  it("leaves ordinary words alone", async () => {
    const { summaryText } = await import("./loop.js");
    expect(summaryText("<summary>I added a build step and a checklist.</summary>")).toBe("I added a build step and a checklist.");
  });
  it("drops <thinking> and <response> wrappers", async () => {
    const { summaryText } = await import("./loop.js");
    expect(summaryText("<thinking>The footer is in index.html.</thinking>\n<response>I changed the footer text.</response>")).toBe("I changed the footer text.");
    expect(summaryText("<thinking>plan</thinking><summary>Done.</summary>")).toBe("Done.");
    expect(summaryText("<thinking>never closed")).toBe("");
  });
});

describe("a reply cut off mid tool call", () => {
  it("answers the unfinished toolUse so the next request is valid", async () => {
    const seen: unknown[][] = [];
    const reply = (content: ContentBlock[], stopReason: "max_tokens" | "end_turn") =>
      ({ output: { message: { role: "assistant", content } }, stopReason, usage: { inputTokens: 1000, outputTokens: 200, totalTokens: 1200 }, metrics: { latencyMs: 1 }, $metadata: {} }) as ConverseCommandOutput;
    const replies = [
      reply([{ text: "Writing the page." }, { toolUse: { toolUseId: "t1", name: "write_file", input: { path: "src/App.jsx" } as never } }], "max_tokens"),
      reply([{ text: "<summary>Done.</summary>" }], "end_turn"),
    ];
    const r = await runAgentLoop(
      { system: "s", history: [], userText: "build" },
      deps({
        ctx: context({}),
        converse: async (_m, input) => {
          seen.push(structuredClone((input.messages ?? []) as unknown[]));
          return replies.shift()!;
        },
      }),
    );
    expect(r.stopped).toBeUndefined();
    const followUp = seen[1]!.at(-1) as { role: string; content: Record<string, unknown>[] };
    expect(followUp.role).toBe("user");
    const results = followUp.content.filter((b) => "toolResult" in b);
    expect(results).toHaveLength(1);
    expect(JSON.stringify(results[0])).toContain("t1");
  });
});

describe("cutOffText", () => {
  it("names the file, the room left and how to split", async () => {
    const { cutOffText } = await import("./loop.js");
    const t = cutOffText(2000, ["src/pages/Settings.jsx"]);
    expect(t).toContain("src/pages/Settings.jsx was not written");
    expect(t).toContain("about 133 lines");
    expect(t).toMatch(/Don't retry the same write/);
    expect(t).toContain("// codaq:more");
  });
});

describe("context trimming keeps the prompt cache", () => {
  it("trims in one step to well below the trigger, then leaves earlier messages alone", async () => {
    const { compact } = await import("./loop.js");
    const big = "x".repeat(20_000);
    const msgs = Array.from({ length: 14 }, (_, i) => ({ role: (i % 2 ? "user" : "assistant") as "user" | "assistant", content: [{ toolResult: { toolUseId: `t${i}`, content: [{ text: big }] } }] })) as never[];
    compact(msgs);
    const sizeAfter = JSON.stringify(msgs).length;
    expect(sizeAfter).toBeLessThan(125_000);
    const snapshot = JSON.stringify(msgs.slice(0, 8));
    // A few more turns: still under the trigger, so nothing earlier changes (cache stays valid).
    (msgs as unknown[]).push({ role: "assistant", content: [{ text: "y".repeat(30_000) }] }, { role: "user", content: [{ text: "z" }] });
    compact(msgs);
    expect(JSON.stringify(msgs.slice(0, 8))).toBe(snapshot);
  });
});
