/**
 * Model comparison with Codaq's own judges. Every model gets the same app requests and Codaq's
 * one-shot build prompt; the result is graded the way Codaq grades a real build:
 *  - the preview build passes,
 *  - the app loads in the real browser check (codaq-lab-browser-check) without runtime errors,
 *  - the phone layout (390px) fits,
 *  - buttons do something (layout audit),
 *  - the visitor-style feature tester (Claude Haiku) finds the requested features working.
 * A second test checks tool calling (the agent edits apps through tools).
 *
 *   NVIDIA_API_KEY=… npx tsx eval/model-bench.ts        (results resume from results/model-bench.json)
 */
import "@codaq/core/endpoints";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { BedrockRuntimeClient, ConverseCommand, type Message, type ToolConfiguration } from "@aws-sdk/client-bedrock-runtime";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { buildApp } from "@codaq/core/preview";
import { AGENT_SYSTEM_PROMPT, parseAgentOutput } from "../src/agent/prompt.js";
import { testFeatures } from "../src/agent/feature-test.js";
import type { BrowserReport, BrowserRequest } from "../src/agent/browser-check.js";

const DIR = new URL("./results/", import.meta.url).pathname;
mkdirSync(DIR, { recursive: true });
const OUT = `${DIR}model-bench.json`;
const br = new BedrockRuntimeClient({ region: "us-east-1", requestHandler: { requestTimeout: 900_000 } as never });
const lambda = new LambdaClient({ region: "us-east-1" });
const NV_KEY = process.env.NVIDIA_API_KEY ?? "";

type Model = { id: string; label: string; via: "bedrock" | "nvidia"; ref: string; priceIn?: number; priceOut?: number };
// Bedrock list prices (USD per million tokens) where known; NVIDIA's API catalog is a free trial.
const MODELS: Model[] = [
  { id: "opus-4.6", label: "Claude Opus 4.6", via: "bedrock", ref: "us.anthropic.claude-opus-4-6-v1", priceIn: 5, priceOut: 25 },
  { id: "haiku-4.5", label: "Claude Haiku 4.5", via: "bedrock", ref: "us.anthropic.claude-haiku-4-5-20251001-v1:0", priceIn: 1, priceOut: 5 },
  { id: "sonnet-4.6", label: "Claude Sonnet 4.6", via: "bedrock", ref: "us.anthropic.claude-sonnet-4-6", priceIn: 3, priceOut: 15 },
  { id: "nemo-super-bedrock", label: "Nemotron 3 Super 120B (Bedrock)", via: "bedrock", ref: "nvidia.nemotron-super-3-120b" },
  { id: "nemo-nano-bedrock", label: "Nemotron Nano 3 30B (Bedrock)", via: "bedrock", ref: "nvidia.nemotron-nano-3-30b" },
  { id: "nemo-ultra", label: "Nemotron 3 Ultra 550B (NVIDIA API)", via: "nvidia", ref: "nvidia/nemotron-3-ultra-550b-a55b" },
  { id: "nemo-3.5-super", label: "Nemotron 3.5 Super VL 120B (NVIDIA API)", via: "nvidia", ref: "nvidia/nemotron-3.5-super-vl-120b-a12b" },
  { id: "mistral-large-4", label: "Mistral Large 4 (NVIDIA API)", via: "nvidia", ref: "mistralai/mistral-large-4-1t-a52b" },
  { id: "pixtral-large", label: "Pixtral Large 25.02 (Bedrock)", via: "bedrock", ref: "us.mistral.pixtral-large-2502-v1:0", priceIn: 2, priceOut: 6 },
  { id: "mistral-large-2402", label: "Mistral Large 24.02 (Bedrock)", via: "bedrock", ref: "mistral.mistral-large-2402-v1:0", priceIn: 4, priceOut: 12 },
];
const only = process.env.MODELS?.split(",");
const models = MODELS.filter((m) => !only || only.includes(m.id)).filter((m) => m.via === "bedrock" || NV_KEY);

const APPS: [string, string][] = [
  ["bakery", "Build a landing page for a bakery in Lagos with a menu and a WhatsApp order button."],
  ["store", "Build an online store with products, a cart, and checkout."],
  ["booking", "Build a booking app where customers pick a date and time for a haircut."],
  ["dashboard", "Build a dashboard showing sales charts and a customer table."],
];

type Result = { ok: boolean; error?: string; ms: number; inTok: number; outTok: number; files?: number; build?: boolean; buildError?: string; rendered?: boolean; pageErrors?: number; mobileFits?: boolean; deadButtons?: number; features?: string; featureOk?: number; featureTotal?: number; pass?: boolean };
const store: Record<string, Result> = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : {};
const save = () => writeFileSync(OUT, JSON.stringify(store, null, 1));

/** One chat call; returns the answer text and token usage. */
async function chat(m: Model, system: string, user: string, maxTokens: number): Promise<{ text: string; inTok: number; outTok: number }> {
  if (m.via === "bedrock") {
    const r = await br.send(new ConverseCommand({ modelId: m.ref, system: [{ text: system }], messages: [{ role: "user", content: [{ text: user }] }], inferenceConfig: { maxTokens, temperature: 0.3 } }));
    const text = (r.output?.message?.content ?? []).map((b) => (b as { text?: string }).text ?? "").join("");
    return { text, inTok: r.usage?.inputTokens ?? 0, outTok: r.usage?.outputTokens ?? 0 };
  }
  const res = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${NV_KEY}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ model: m.ref, messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: maxTokens, temperature: 0.3, stream: true, stream_options: { include_usage: true } }),
    signal: AbortSignal.timeout(1_200_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  let text = "";
  let inTok = 0;
  let outTok = 0;
  let buf = "";
  const dec = new TextDecoder();
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") continue;
      try {
        const j = JSON.parse(data) as { choices?: { delta?: { content?: string | null } }[]; usage?: { prompt_tokens: number; completion_tokens: number } };
        text += j.choices?.[0]?.delta?.content ?? "";
        if (j.usage) (inTok = j.usage.prompt_tokens), (outTok = j.usage.completion_tokens);
      } catch {
        /* keep-alive or partial line */
      }
    }
  }
  return { text, inTok, outTok };
}

async function browser(req: BrowserRequest): Promise<BrowserReport> {
  const r = await lambda.send(new InvokeCommand({ FunctionName: "codaq-lab-browser-check", Payload: Buffer.from(JSON.stringify(req)) }));
  if (r.FunctionError) throw new Error(`browser check: ${Buffer.from(r.Payload ?? []).toString().slice(0, 200)}`);
  return JSON.parse(Buffer.from(r.Payload ?? []).toString()) as BrowserReport;
}

async function benchApp(m: Model, label: string, prompt: string): Promise<Result> {
  const t0 = Date.now();
  let gen: { text: string; inTok: number; outTok: number };
  try {
    gen = await chat(m, AGENT_SYSTEM_PROMPT, `${prompt}\n\nThe project has no files yet.`, 32_000).catch(async (e) => {
      // Some models cap output lower: try once with a smaller limit.
      if (!/max|token|length|limit|valid/i.test(String((e as Error).message))) throw e;
      return chat(m, AGENT_SYSTEM_PROMPT, `${prompt}\n\nThe project has no files yet.`, 16_000).catch((e2) => {
        if (!/max|token|length|limit|valid/i.test(String((e2 as Error).message))) throw e2;
        return chat(m, AGENT_SYSTEM_PROMPT, `${prompt}\n\nThe project has no files yet.`, 8_000);
      });
    });
  } catch (e) {
    return { ok: false, error: `${(e as Error).name}: ${(e as Error).message}`.slice(0, 200), ms: Date.now() - t0, inTok: 0, outTok: 0, pass: false };
  }
  const ms = Date.now() - t0;
  const parsed = parseAgentOutput(gen.text);
  const files = parsed.files;
  const r: Result = { ok: true, ms, inTok: gen.inTok, outTok: gen.outTok, files: Object.keys(files).length };
  const b = buildApp(files, "preview");
  r.build = Object.keys(files).length > 0 && b.errors.length === 0;
  if (b.errors.length) r.buildError = `${b.errors[0]!.file}: ${b.errors[0]!.message}`.slice(0, 160);
  if (!r.build) return { ...r, pass: false };
  try {
    const [desk, phone] = await Promise.all([browser({ files, audit: true }), browser({ files, viewport: { width: 390, height: 844 }, audit: true })]);
    r.rendered = desk.rendered;
    r.pageErrors = desk.pageErrors.length;
    r.mobileFits = phone.horizontalOverflowPx <= 2;
    r.deadButtons = (desk.audit?.deadButtons ?? []).length;
    const ft = await testFeatures({ request: prompt, plan: parsed.plan, files, browser, deadline: Date.now() + 240_000 }).catch(() => null);
    if (ft) {
      r.featureOk = ft.results.filter((x) => x.works).length;
      r.featureTotal = ft.results.length;
      r.features = ft.results.map((x) => `${x.works ? "✓" : "✗"} ${x.feature}`).join("; ").slice(0, 400);
    }
  } catch (e) {
    r.error = `browser: ${(e as Error).message}`.slice(0, 200);
  }
  const featureShare = r.featureTotal ? (r.featureOk ?? 0) / r.featureTotal : 0;
  r.pass = Boolean(r.build && r.rendered && r.pageErrors === 0 && featureShare >= 0.7);
  return r;
}

/** Tool calling: create two files through write_file and finish with check_build. */
async function benchTools(m: Model): Promise<Result> {
  const t0 = Date.now();
  const files: Record<string, string> = {};
  const calls: string[] = [];
  let bad = 0;
  let inTok = 0;
  let outTok = 0;
  const task = "Create a tiny React app in this project: src/main.jsx that renders <App /> into #root, and src/App.jsx with a button that counts clicks. Use the write_file tool for each file, then call check_build, then reply DONE.";
  const sys = "You are a coding agent. You change the project only through the tools provided.";
  try {
    if (m.via === "bedrock") {
      const toolConfig: ToolConfiguration = {
        tools: [
          { toolSpec: { name: "write_file", description: "Create or replace a file", inputSchema: { json: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } } } },
          { toolSpec: { name: "check_build", description: "Build the app and report errors", inputSchema: { json: { type: "object", properties: {} } } } },
        ],
      };
      const messages: Message[] = [{ role: "user", content: [{ text: task }] }];
      for (let turn = 0; turn < 8; turn++) {
        const r = await br.send(new ConverseCommand({ modelId: m.ref, system: [{ text: sys }], messages, toolConfig, inferenceConfig: { maxTokens: 4000, temperature: 0.2 } }));
        inTok += r.usage?.inputTokens ?? 0;
        outTok += r.usage?.outputTokens ?? 0;
        const content = r.output?.message?.content ?? [];
        messages.push({ role: "assistant", content });
        const uses = content.filter((c) => (c as { toolUse?: unknown }).toolUse).map((c) => (c as { toolUse: { toolUseId: string; name: string; input: Record<string, string> } }).toolUse);
        if (!uses.length) break;
        const results = uses.map((u) => {
          calls.push(u.name);
          let text = "ok";
          if (u.name === "write_file") {
            if (typeof u.input?.path !== "string" || typeof u.input?.content !== "string") (bad++, (text = "error: path and content are required"));
            else files[u.input.path] = u.input.content;
          }
          if (u.name === "check_build") text = JSON.stringify({ errors: buildApp(files, "preview").errors.slice(0, 3) });
          return { toolResult: { toolUseId: u.toolUseId, content: [{ text }] } };
        });
        messages.push({ role: "user", content: results as never });
      }
    } else {
      const tools = [
        { type: "function", function: { name: "write_file", description: "Create or replace a file", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } } },
        { type: "function", function: { name: "check_build", description: "Build the app and report errors", parameters: { type: "object", properties: {} } } },
      ];
      const messages: Record<string, unknown>[] = [{ role: "system", content: sys }, { role: "user", content: task }];
      for (let turn = 0; turn < 8; turn++) {
        const res = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${NV_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ model: m.ref, messages, tools, tool_choice: "auto", max_tokens: 4000, temperature: 0.2 }), signal: AbortSignal.timeout(300_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
        const d = (await res.json()) as { choices: { message: { content?: string; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[]; usage?: { prompt_tokens: number; completion_tokens: number } };
        inTok += d.usage?.prompt_tokens ?? 0;
        outTok += d.usage?.completion_tokens ?? 0;
        const msg = d.choices[0]!.message;
        messages.push({ role: "assistant", content: msg.content ?? "", ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) });
        if (!msg.tool_calls?.length) break;
        for (const tc of msg.tool_calls) {
          calls.push(tc.function.name);
          let text = "ok";
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(tc.function.arguments || "{}");
          } catch {
            bad++;
            text = "error: arguments are not valid JSON";
          }
          if (tc.function.name === "write_file") {
            if (typeof args.path !== "string" || typeof args.content !== "string") (bad++, (text = "error: path and content are required"));
            else files[args.path] = args.content;
          }
          if (tc.function.name === "check_build") text = JSON.stringify({ errors: buildApp(files, "preview").errors.slice(0, 3) });
          messages.push({ role: "tool", tool_call_id: tc.id, content: text });
        }
      }
    }
  } catch (e) {
    return { ok: false, error: `${(e as Error).name}: ${(e as Error).message}`.slice(0, 200), ms: Date.now() - t0, inTok, outTok, pass: false };
  }
  const withIndex = { "index.html": '<div id="root"></div>', "package.json": '{"dependencies":{"react":"^18.3.1","react-dom":"^18.3.1"}}', ...files };
  const built = buildApp(withIndex, "preview").errors.length === 0;
  const wrote = ["src/main.jsx", "src/App.jsx"].every((p) => p in files);
  return { ok: true, ms: Date.now() - t0, inTok, outTok, files: Object.keys(files).length, build: built, features: `calls: ${calls.join(", ")}; invalid calls: ${bad}`, pass: wrote && calls.includes("check_build") && bad === 0 && built };
}

await Promise.all(
  models.map(async (m) => {
    for (const [label, prompt] of APPS) {
      const k = `${m.id}|${label}`;
      if (store[k]?.ok || (store[k] && !process.env.RETRY_ERRORS)) continue;
      store[k] = await benchApp(m, label, prompt);
      save();
      console.log(`${m.label.padEnd(42)} ${label.padEnd(10)} ${store[k]!.pass ? "PASS" : "FAIL"} ${JSON.stringify(store[k]).slice(0, 260)}`);
    }
    const k = `${m.id}|tools`;
    if (!store[k]?.ok || process.env.RETRY_ERRORS) {
      store[k] = await benchTools(m);
      save();
      console.log(`${m.label.padEnd(42)} tools      ${store[k]!.pass ? "PASS" : "FAIL"} ${JSON.stringify(store[k]).slice(0, 260)}`);
    }
  }),
);
console.log("ALL DONE");
