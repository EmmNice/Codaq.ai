/**
 * Codaq's permission rules for the SDK's own file tools. Codaq's tools already apply them inside
 * runTool(); this covers Write and Edit, and keeps every file tool inside the project.
 */
import { assessRisk, type PermissionContext, type PermissionRequest } from "../permissions.js";
import { readFile } from "node:fs/promises";
import { insideRoot, isAgentConfig } from "./disk.js";
import { relative, resolve } from "node:path";

/** SDK tools that stay on. No shell: it could read the API key and the task's cloud credentials. */
export const FILE_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep"];
export const BLOCKED_TOOLS = ["Bash", "WebFetch", "WebSearch", "NotebookEdit", "Task", "Agent"];
/** Codaq tools the SDK's file tools replace. Everything else is offered to the agent. */
export const REPLACED_TOOLS = new Set(["list_files", "read_file", "read_files", "search_files", "write_file", "edit_file"]);

export type Verdict = { allow: true } | { allow: false; reason: string };

export interface Gate {
  root: string;
  readOnly: boolean;
  permissions: () => PermissionContext;
  approve: (request: PermissionRequest) => Promise<"approved" | "denied" | "timeout">;
}

export async function judgeFileTool(tool: string, input: Record<string, unknown>, gate: Gate): Promise<Verdict> {
  if (!FILE_TOOLS.includes(tool)) return { allow: false, reason: `${tool} isn't available here.` };
  const target = String(input.file_path ?? input.path ?? ".");
  // Glob's pattern and Grep's glob are file paths too.
  const globs = [tool === "Glob" ? input.pattern : undefined, input.glob].map((g) => String(g ?? ""));
  if (!insideRoot(gate.root, target) || globs.some((g) => g.startsWith("/") || g.startsWith("~") || g.includes(".."))) return { allow: false, reason: "Only files inside the project can be used." };
  const path = relative(resolve(gate.root), resolve(gate.root, target));
  if (isAgentConfig(path)) return { allow: false, reason: "Agent settings can't be changed." };
  if (tool !== "Write" && tool !== "Edit") return { allow: true };
  if (gate.readOnly) return { allow: false, reason: "This request asked for no changes." };
  // Judge the file as it will be after the change, so an edit is checked like a write.
  let content = String(input.content ?? "");
  if (tool === "Edit") {
    const current = await readFile(resolve(gate.root, target), "utf8").catch(() => "");
    const [from, to] = [String(input.old_string ?? ""), String(input.new_string ?? "")];
    content = input.replace_all ? current.split(from).join(to) : current.replace(from, () => to);
  }
  const risk = await assessRisk("write_file", { path, content }, gate.permissions());
  if (!risk) return { allow: true };
  const decision = await gate.approve(risk);
  return decision === "approved" ? { allow: true } : { allow: false, reason: decision === "denied" ? "The user said no." : "No answer in time; treat it as no." };
}
