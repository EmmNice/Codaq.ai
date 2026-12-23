/**
 * The Claude Agent SDK as the build engine. It works on a copy of the project on disk; Codaq's
 * tools, permission rules, budget and verification stay in charge. Runs in a container (see
 * agent-runner/), never in the worker Lambda.
 */
import { lstat, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { apiModelId } from "../../llm/config.js";
import { runTool, toolSpecs, type ToolContext } from "../tools.js";
import { insideRoot, readProject, removeFiles, writeProject, type FileMap } from "./disk.js";
import { codaqInstructions, designSkill } from "./instructions.js";
import { BLOCKED_TOOLS, FILE_TOOLS, judgeFileTool, REPLACED_TOOLS } from "./policy.js";

/** The parts of the SDK used here; the container installs the package. */
export interface AgentSdk {
  query(args: { prompt: string; options: Record<string, unknown> }): AsyncIterable<any>;
  tool(name: string, description: string, shape: Record<string, unknown>, handler: (args: any) => Promise<unknown>): unknown;
  createSdkMcpServer(options: { name: string; tools: unknown[] }): unknown;
}

export interface SdkBuildInput {
  sdk: AgentSdk;
  root: string;
  configDir: string;
  prompt: string;
  bedrockModelId: string;
  apiKey: string;
  /** Tool context holding the project map; the same one the current loop uses. */
  ctx: ToolContext;
  /** Model spend allowed for this run, in raw (before markup) US dollars. */
  maxBudgetUsd: number;
  maxTurns: number;
  abort: AbortController;
  onEvent: (event: { kind: "text" | "tool"; text: string }) => Promise<void>;
  /** Codaq's independent checks. Returns problems to fix; empty when the build passes. */
  verify: () => Promise<string[]>;
  maxRepairRounds?: number;
}

export interface SdkBuildResult {
  stopped?: "budget" | "limit" | "user" | "model_error";
  finalText: string;
  /** What the SDK says was spent. An estimate: reconcile against Anthropic's usage reports. */
  costUsd: number;
  problems: string[];
  repairRounds: number;
}

/** Loose shape for the SDK's tool registration; runTool() validates the real schema. */
export function toShape(schema: any): Record<string, unknown> {
  const required = new Set<string>(schema?.required ?? []);
  return Object.fromEntries(
    Object.entries<any>(schema?.properties ?? {}).map(([name, p]) => {
      const base = p.type === "string" ? z.string() : p.type === "number" || p.type === "integer" ? z.number() : p.type === "boolean" ? z.boolean() : p.type === "array" ? z.array(z.any()) : z.any();
      const described = p.description ? base.describe(p.description) : base;
      return [name, required.has(name) ? described : described.optional()];
    }),
  );
}

export async function runSdkBuild(input: SdkBuildInput): Promise<SdkBuildResult> {
  const { sdk, ctx, root } = input;
  // The skill lives in the run's own config directory, outside the project.
  if (insideRoot(root, input.configDir)) throw new Error("configDir must be outside the project");
  await mkdir(join(input.configDir, "skills", "codaq-design"), { recursive: true });
  await writeFile(join(input.configDir, "skills", "codaq-design", "SKILL.md"), designSkill());
  await writeProject(root, ctx.files);

  let onDisk: FileMap = await readProject(root);
  /** Takes the agent's file edits into the project map, with the same bookkeeping as the loop. */
  const pull = async () => {
    const now = await readProject(root);
    for (const [path, content] of Object.entries(now)) {
      if (onDisk[path] === content) continue;
      ctx.files[path] = content;
      ctx.changed.add(path);
      ctx.deleted.delete(path);
      ctx.evidence.lastChange = ++ctx.evidence.seq;
    }
    for (const path of Object.keys(onDisk)) {
      if (path in now) continue;
      // Still there but not readable as text (too large, binary): not a deletion.
      if (await lstat(join(root, path)).then(() => true, () => false)) continue;
      delete ctx.files[path];
      ctx.deleted.add(path);
    }
    onDisk = now;
  };
  const push = async () => {
    await removeFiles(root, Object.keys(onDisk).filter((p) => !(p in ctx.files)));
    await writeProject(root, ctx.files);
    onDisk = await readProject(root);
  };

  // Codaq tools work on the project map, one at a time, so disk and map never cross.
  let queue: Promise<unknown> = Promise.resolve();
  const codaqTools = toolSpecs(ctx)
    .map((t) => t.toolSpec!)
    .filter((t) => !REPLACED_TOOLS.has(t.name!))
    .map((t) =>
      sdk.tool(t.name!, t.description!, toShape((t.inputSchema as { json: unknown }).json), (args) => {
        const run = queue.then(async () => {
          await pull();
          await input.onEvent({ kind: "tool", text: t.name! });
          const { result, ok } = await runTool(t.name!, args, ctx);
          await push();
          const image = typeof result._image === "string" ? result._image : null;
          delete result._image;
          return { content: [{ type: "text", text: JSON.stringify(result).slice(0, 16_000) }, ...(image ? [{ type: "image", data: image, mimeType: "image/png" }] : [])], isError: !ok };
        });
        queue = run.catch(() => undefined);
        return run;
      }),
    );

  const gate = {
    root,
    readOnly: Boolean(ctx.readOnly),
    permissions: () => ({ startFiles: ctx.startFiles ?? {}, files: ctx.files, popularity: ctx.popularity }),
    approve: async (request: Parameters<NonNullable<ToolContext["approve"]>>[0]) => (ctx.approve ? ctx.approve(request) : ("approved" as const)),
  };
  // A hook runs for every call, including ones the SDK would otherwise approve by itself.
  const preToolUse = async (hook: { tool_name: string; tool_input: Record<string, unknown> }) => {
    if (hook.tool_name.startsWith("mcp__codaq__") || hook.tool_name === "Skill" || hook.tool_name === "TodoWrite") return {};
    await pull();
    const verdict = await judgeFileTool(hook.tool_name, hook.tool_input, gate);
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: verdict.allow ? "allow" : "deny", ...(verdict.allow ? {} : { permissionDecisionReason: verdict.reason }) } };
  };

  let spent = 0;
  let finalText = "";
  let stopped: SdkBuildResult["stopped"];
  let prompt = input.prompt;
  let problems: string[] = [];
  let repairRounds = 0;
  const maxRepairs = input.maxRepairRounds ?? 3;
  let sessionId: string | undefined;

  for (;;) {
    const remaining = input.maxBudgetUsd - spent;
    if (remaining <= 0) {
      stopped = "budget";
      break;
    }
    try {
      for await (const message of sdk.query({
        prompt,
        options: {
          cwd: root,
          model: apiModelId(input.bedrockModelId),
          systemPrompt: { type: "preset", preset: "claude_code", append: codaqInstructions() },
          // "user" is the empty config directory above. Nothing inside the project is loaded as settings.
          settingSources: ["user"],
          skills: ["codaq-design"],
          tools: [...FILE_TOOLS, "Skill", "TodoWrite"],
          disallowedTools: BLOCKED_TOOLS,
          mcpServers: { codaq: sdk.createSdkMcpServer({ name: "codaq", tools: codaqTools }) },
          allowedTools: ["mcp__codaq", "Skill", "TodoWrite"],
          permissionMode: "dontAsk",
          hooks: { PreToolUse: [{ hooks: [preToolUse] }] },
          maxTurns: input.maxTurns,
          maxBudgetUsd: remaining,
          abortController: input.abort,
          ...(sessionId ? { resume: sessionId } : {}),
          env: { PATH: process.env.PATH, HOME: input.configDir, CLAUDE_CONFIG_DIR: input.configDir, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_AGENT_SDK_CLIENT_APP: "codaq", ANTHROPIC_API_KEY: input.apiKey },
        },
      })) {
        if (message.session_id) sessionId = message.session_id;
        if (message.type === "assistant") {
          for (const block of message.message?.content ?? []) if (block.type === "text" && block.text) await input.onEvent({ kind: "text", text: block.text });
        }
        if (message.type === "result") {
          spent += message.total_cost_usd ?? 0;
          if (message.subtype === "success") finalText = message.result ?? "";
          else stopped = message.subtype === "error_max_budget_usd" ? "budget" : message.subtype === "error_max_turns" ? "limit" : "model_error";
        }
      }
    } catch (e) {
      stopped = input.abort.signal.aborted ? "user" : "model_error";
      console.error("sdk build failed", (e as Error).message);
    }
    await queue;
    await pull();
    if (input.abort.signal.aborted) stopped = "user";
    if (stopped) break;
    problems = await input.verify();
    if (!problems.length || repairRounds >= maxRepairs) break;
    repairRounds++;
    await push();
    prompt = `Codaq's checks found problems. Fix them all, then check again.\n\n${problems.join("\n")}`;
  }
  return { ...(stopped ? { stopped } : {}), finalText, costUsd: spent, problems, repairRounds };
}
