import { describe, expect, it } from "vitest";
import { selfCheckPrompt, stillFailingNote } from "./self-check.js";
import { runAgentLoop, type LoopDeps } from "./loop.js";
import { getModel } from "@codaq/core";
import type { ToolContext } from "./tools.js";

const WEB = { "src/main.jsx": "import App from './App'", "src/App.jsx": "export default () => null" };
function facts(over: { changed?: string[]; files?: Record<string, string>; evidence?: Partial<ToolContext["evidence"]> } = {}) {
  return {
    changed: new Set(over.changed ?? []),
    deleted: new Set<string>(),
    files: over.files ?? WEB,
    evidence: { seq: 10, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [], ...over.evidence },
  };
}

describe("verified finish: selfCheckPrompt", () => {
  it("nothing changed: no extra turn", () => {
    expect(selfCheckPrompt(facts())).toBeNull();
  });

  it("changed after the last check: asks for build + browser for a web app", () => {
    const t = selfCheckPrompt(facts({ changed: ["src/App.jsx"], evidence: { lastChange: 8, lastBrowserOk: 5 } }))!;
    expect(t).toMatch(/after your last successful check/);
    expect(t).toMatch(/check_build/);
    expect(t).toMatch(/check_in_browser at desktop and mobile/);
    expect(t).not.toMatch(/git_status/); // one file: no diff review needed
  });

  it("checked after the last change: accepted", () => {
    expect(selfCheckPrompt(facts({ changed: ["src/App.jsx"], evidence: { lastChange: 5, lastBrowserOk: 7 } }))).toBeNull();
    expect(selfCheckPrompt(facts({ changed: ["src/App.jsx"], evidence: { lastChange: 5, lastBuildOk: 6 } }))).toBeNull();
  });

  it("backend change: asks to start the server and call the endpoints", () => {
    const t = selfCheckPrompt(facts({ changed: ["server/index.js"], files: { "server/index.js": "x", "package.json": "{}" }, evidence: { lastChange: 3 } }))!;
    expect(t).toMatch(/start_server/);
    expect(t).toMatch(/http_request/);
    expect(t).toMatch(/server_logs/);
  });

  it("tests in the project: asks to run them", () => {
    const t = selfCheckPrompt(facts({ changed: ["src/sum.js"], files: { "src/sum.js": "x", "src/sum.test.js": "y" }, evidence: { lastChange: 3 } }))!;
    expect(t).toMatch(/npm test/);
  });

  it("3+ files changed and verified but never reviewed: asks for a diff review only", () => {
    const t = selfCheckPrompt(facts({ changed: ["src/App.jsx", "src/a.jsx", "src/b.jsx"], evidence: { lastChange: 5, lastBrowserOk: 7 } }))!;
    expect(t).toMatch(/review the whole change/);
    expect(t).toMatch(/git_status/);
    expect(t).not.toMatch(/check_build/);
  });

  it("3+ files, checked and reviewed after the last change: accepted", () => {
    expect(selfCheckPrompt(facts({ changed: ["src/App.jsx", "src/a.jsx", "src/b.jsx"], evidence: { lastChange: 5, lastBrowserOk: 7, lastReview: 8 } }))).toBeNull();
  });
});

describe("verified finish: stillFailingNote", () => {
  it("no failures: nothing to add", () => {
    expect(stillFailingNote([], "Done.")).toBeNull();
    expect(stillFailingNote(undefined, "Done.")).toBeNull();
  });
  it("failures the summary doesn't mention are told plainly", () => {
    const n = stillFailingNote(["page error: TypeError: x is undefined", "mobile: horizontal overflow 40px"], "I built the shop page.")!;
    expect(n).toMatch(/still found 2 problems/);
    expect(n).toMatch(/TypeError/);
  });
  it("failures already in the summary aren't repeated", () => {
    expect(stillFailingNote(["mobile: horizontal overflow 40px"], "Still failing: Mobile: horizontal overflow on the pricing table.")).toBeNull();
  });
});

describe("verified finish: the loop sends the agent back once", () => {
  const model = getModel("claude-sonnet-4-6");
  const endTurn = (text: string) => ({ output: { message: { role: "assistant", content: [{ text }] } }, stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 10 } });
  const base = (overrides: Partial<LoopDeps>): LoopDeps =>
    ({
      models: [model],
      ctx: { files: {}, changed: new Set(), deleted: new Set(), read: new Set(), evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] }, log: () => undefined, timeLeftMs: () => 600_000 } as unknown as ToolContext,
      verify: async () => ({ ok: true, failures: [], report: {} }),
      onEvent: () => undefined,
      isCancelled: async () => false,
      budgetMicro: () => 50_000_000,
      deadline: Date.now() + 600_000,
      hardDeadline: Date.now() + 600_000,
      retryBaseMs: 1,
      ...overrides,
    }) as LoopDeps;

  it("a finish without its own check gets one more turn with the self-check message", async () => {
    const seen: string[] = [];
    let calls = 0;
    const r = await runAgentLoop(
      { system: "s", history: [], userText: "build it" },
      base({
        converse: async (_m, input) => {
          calls++;
          const last = input.messages!.at(-1)!;
          seen.push(((last.content ?? [])[0] as { text?: string })?.text ?? "");
          return endTurn(calls === 1 ? "<summary>Done</summary>" : "<summary>Checked: build passed, page works on desktop and mobile.</summary>") as never;
        },
        beforeFinish: () => "Before you finish: check it.",
      }),
    );
    expect(calls).toBe(2);
    expect(seen[1]).toBe("Before you finish: check it.");
    expect(r.selfCheckRounds).toBe(1);
    expect(r.finalText).toMatch(/Checked/);
  });

  it("never more than once, and not when the agent already checked", async () => {
    let calls = 0;
    let asked = 0;
    await runAgentLoop(
      { system: "s", history: [], userText: "build it" },
      base({
        converse: async () => {
          calls++;
          return endTurn("<summary>Done</summary>") as never;
        },
        beforeFinish: () => {
          asked++;
          return "Before you finish: check it.";
        },
      }),
    );
    expect(asked).toBe(1);
    expect(calls).toBe(2);

    let calls2 = 0;
    const r2 = await runAgentLoop(
      { system: "s", history: [], userText: "build it" },
      base({
        converse: async () => {
          calls2++;
          return endTurn("<summary>Done</summary>") as never;
        },
        beforeFinish: () => null,
      }),
    );
    expect(calls2).toBe(1);
    expect(r2.selfCheckRounds).toBe(0);
  });
});
