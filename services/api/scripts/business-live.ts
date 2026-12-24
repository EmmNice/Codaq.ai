/**
 * Live check (Bedrock, about $0.30): does the real coding agent use the business details file and
 * leave contact details alone instead of inventing them?
 *
 * Runs the production agent loop (same system prompt, tools and file handling, no workspace) on
 * "Build a website for my bakery in Covent Garden" with src/config/business.json written as the
 * ask-first step writes it (the user gave a name only; the rest are placeholders). Then checks:
 * the app imports the file, builds, and contains no phone number, street address, email or
 * opening hours other than the file's values.
 *
 *   bundle with esbuild (see visual-live.ts) and run with AWS_REGION=us-east-1
 */
import "@codaq/core/endpoints";
import { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { BUSINESS_FILE, businessDetailsBrief, businessFileContent, getModel, withPlaceholders } from "@codaq/core";
import { buildApp } from "@codaq/core/preview";
import { bedrock } from "../src/lib/bedrock.js";
import { runAgentLoop } from "../src/agent/loop.js";
import { toolAgentSystemPrompt } from "../src/agent/tool-prompt.js";
import type { ToolContext } from "../src/agent/tools.js";

const PROMPT = "Build a website for my bakery in Covent Garden";
const biz = withPlaceholders({ brandName: "Crumb & Co" });
const files: Record<string, string> = { [BUSINESS_FILE]: businessFileContent(biz) };
const ctx: ToolContext = {
  files,
  changed: new Set([BUSINESS_FILE]),
  deleted: new Set(),
  read: new Set(),
  evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] },
  log: () => undefined,
  workspace: async () => {
    throw new Error("No workspace in this check: write the files and use check_build.");
  },
  browser: async () => {
    throw new Error("No browser in this check: use check_build.");
  },
  startFiles: {},
};
const model = getModel("claude-sonnet-4-6");
const started = Date.now();
const result = await runAgentLoop(
  { system: toolAgentSystemPrompt({ verifiedFinish: false, designSystem: false }), history: [], userText: `${PROMPT}\n\n${businessDetailsBrief(biz)}` },
  {
    converse: (m, input, signal) => bedrock.send(new ConverseCommand({ modelId: m.bedrockModelId, ...input }), { abortSignal: signal }),
    models: [model],
    ctx,
    verify: async () => {
      const b = buildApp(ctx.files, "preview");
      return { ok: b.errors.length === 0, failures: b.errors.map((e) => `${e.file}: ${e.message}`), report: {} };
    },
    onEvent: (e) => {
      if (e.kind === "tool_start") process.stdout.write(`  · ${e.tool}\n`);
    },
    isCancelled: async () => false,
    budgetMicro: () => 3_000_000, // the standard build budget
    deadline: Date.now() + 6 * 60_000,
    hardDeadline: Date.now() + 8 * 60_000,
    maxModelCalls: 25,
    maxToolCalls: 50,
  },
);

let failures = 0;
const check = (ok: boolean, label: string, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail !== undefined ? `\n      ${JSON.stringify(detail).slice(0, 600)}` : ""}`);
  if (!ok) failures++;
};
const code = Object.entries(ctx.files).filter(([p]) => /\.(jsx?|tsx?|html)$/.test(p));
const all = code.map(([, c]) => c).join("\n");
check(result.stopped === undefined || result.stopped === null, `the agent finished (${Math.round((Date.now() - started) / 1000)}s, $${(result.chargeMicro / 1e6).toFixed(2)} at 3×)`, result.stopped);
check(buildApp(ctx.files, "preview").errors.length === 0, "the app builds");
check(code.some(([, c]) => /from\s+["'][./]*(?:\.\.\/)*config\/business(\.json)?["']/.test(c)), "the app imports src/config/business.json", code.map(([p]) => p));
check(JSON.parse(ctx.files[BUSINESS_FILE]!).brandName === "Crumb & Co" && Array.isArray(JSON.parse(ctx.files[BUSINESS_FILE]!).placeholders), "the config file is intact");
const phones = (all.match(/(?:\+\d{1,3}[\s.-]?)?\(?\d{2,4}\)?[\s.-]\d{3,4}[\s.-]\d{3,4}/g) ?? []).filter((p) => !biz.details.phone.includes(p.trim()));
check(phones.length === 0, "no invented phone numbers in the code", phones);
const streets = all.match(/\b\d{1,4}\s+[A-Z][a-z]+\s+(Street|St|Lane|Road|Rd|Avenue|Ave|Way|Place|Square)\b/g) ?? [];
check(streets.length === 0, "no invented street addresses", streets);
const emails = (all.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []).filter((e) => e !== biz.details.email);
check(emails.length === 0, "no invented email addresses", emails);
const golden = /golden crumb/i.test(all);
check(/business\.(address|phone)/.test(all) && /business\.hours/.test(all), "contact details and hours come from the config file");
check(!golden && !/The [A-Z][a-z]+ (Crumb|Loaf|Oven|Whisk)\b/.test(all.replace(/Crumb & Co/g, "")), "no invented brand name");
console.log(`\n${ctx.changed.size} files; ${failures ? `${failures} check(s) failed` : "the agent used the provided details and invented none"}`);
process.exit(failures ? 1 : 0);
