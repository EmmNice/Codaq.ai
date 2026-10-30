/**
 * The website → pitch deck → launch graphics flow, run with the real agent loop, tools, prompt and
 * models, locally (no deploy): a real browser renders and checks the app and the designs.
 *   CHROMIUM_PATH=... npx tsx eval/brand-flow-local.ts
 * Writes every render to $OUT (default eval/results/artifacts/brand-flow) for a look.
 * Not covered here: the deployed worker's wiring, paid image generation, the workspace container.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { ConverseCommand, type ConverseCommandOutput, type Message } from "@aws-sdk/client-bedrock-runtime";
import { decideRoute, getModel, type ModelSpec } from "@codaq/core";
import { brandBlock, readBrand, BRAND_FILE } from "../src/agent/brand.js";
import { checkInBrowser, type BrowserRequest } from "../src/agent/browser-check.js";
import { createLogoKit, type LogoBrief } from "../src/agent/logo-kit.js";
import { runAgentLoop, summaryText } from "../src/agent/loop.js";
import { TOOL_AGENT_SYSTEM_PROMPT } from "../src/agent/tool-prompt.js";
import type { FileMap, ToolContext } from "../src/agent/tools.js";
import { buildApp } from "@codaq/core/preview";
import { bedrock } from "../src/lib/bedrock.js";
import { artifactDir } from "./artifacts.js";

/** Same as worker/agent-run.ts withToday (not imported: that module needs a deployed stage's settings). */
const withToday = (text: string, now = new Date()) => `${text}\n\n(Today is ${now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}.)`;

const OUT = process.env.OUT ?? artifactDir("brand-flow");
mkdirSync(OUT, { recursive: true });
const MODEL = getModel(process.env.MODEL ?? "claude-sonnet-4-6");
const PROMPTS = ["Build a website for my coffee brand.", "Turn this into a pitch deck.", "Now create launch graphics in the same style."];

const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 300)}`}`);
  if (!ok) fail.push(name);
};
const browser = (req: BrowserRequest) => checkInBrowser(req);
const designs: { name: string; format: string; width: number; height: number; file: string }[] = [];
/** One turn per run (STEP=1|2|3): each run continues from the state the previous one saved. */
const STEP = Number(process.env.STEP ?? 1);
const STATE = `${OUT}/state.json`;
const saved = STEP > 1 && existsSync(STATE) ? (JSON.parse(readFileSync(STATE, "utf8")) as { files: FileMap; history: Message[]; rawMicro: number; designs: typeof designs; t3before?: FileMap }) : null;
if (STEP > 1 && !saved) throw new Error("Run STEP=1 first.");
let files: FileMap = saved?.files ?? {};
const history: Message[] = saved?.history ?? [];
let rawMicro = saved?.rawMicro ?? 0;
designs.push(...(saved?.designs ?? []));
const save = () => writeFileSync(STATE, JSON.stringify({ files, history, rawMicro, designs }));

async function turn(n: number, prompt: string) {
  const route = decideRoute({ prompt, fileCount: Object.keys(files).length, plan: "SCALE", requestedModel: "auto", classified: null } as never);
  console.log(`\n── Turn ${n}: "${prompt}" → ${route.intent} (${route.complexity}, Auto would pick ${route.model})`);
  check(`turn ${n} goes to the building agent`, ["build", "change"].includes(route.intent), route.intent);
  check(`turn ${n} is not sized for the cheapest model`, route.complexity !== "light", route.complexity);

  const before = { ...files };
  const ctx: ToolContext = {
    files: { ...files },
    workspace: async () => {
      throw new Error("No workspace in this local run: use check_build and check_in_browser.");
    },
    browser,
    changed: new Set(),
    deleted: new Set(),
    read: new Set(),
    evidence: { seq: 0, lastChange: 0, lastExec: 0, lastBrowserOk: 0, commands: [], servers: [], http: [] },
    log: () => undefined,
    startFiles: { ...files },
    media: {
      storeDesign: async (d) => {
        const file = `${OUT}/t${n}-${d.name.replace(/[^\w-]+/g, "-")}.png`;
        writeFileSync(file, Buffer.from(d.png, "base64"));
        designs.push({ name: d.name, format: d.format, width: d.width, height: d.height, file });
        return { url: `https://assets.example/${d.name}.png` };
      },
      createLogo: async (brief: LogoBrief) => {
        const kit = await createLogoKit(brief, { render: async (app) => (await browser({ files: { "src/App.jsx": app }, screenshot: true, viewport: { width: 1200, height: 900 } })).screenshot });
        rawMicro += kit.usage?.rawMicro ?? 0;
        return kit;
      },
    },
  };
  // The same additions the worker makes (agent-run.ts): today's date and the project's brand kit.
  let userText = withToday(prompt);
  const kit = readBrand(files);
  if (kit) userText = `${userText}\n\n${brandBlock(kit, files)}`;
  check(`turn ${n}: the brand kit is ${n === 1 ? "not there yet" : "given to the agent"}`, n === 1 ? !kit : Boolean(kit), kit?.name);

  const result = await runAgentLoop(
    { system: TOOL_AGENT_SYSTEM_PROMPT, history: [...history], userText },
    {
      converse: async (m: ModelSpec, input, signal) => (await bedrock.send(new ConverseCommand({ modelId: m.bedrockModelId, ...input }), { abortSignal: signal })) as ConverseCommandOutput,
      models: [MODEL],
      ctx,
      verify: async () => {
        const b = buildApp(ctx.files, "preview");
        if (b.errors.length || !b.entry) return { ok: false, failures: b.errors.map((e) => `${e.file}: ${e.message}`).slice(0, 5), report: {} };
        const r = await browser({ files: ctx.files, viewport: { width: 1280, height: 800 } });
        return { ok: r.ok, failures: r.ok ? [] : [...r.pageErrors, ...r.buildErrors].slice(0, 5), report: {} };
      },
      onEvent: (e) => {
        if (e.kind === "tool_start") console.log(`   · ${e.summary ?? e.tool}`);
      },
      isCancelled: async () => false,
      budgetMicro: () => 8_000_000,
      deadline: Date.now() + 14 * 60_000,
      hardDeadline: Date.now() + 15 * 60_000,
      maxOutputTokens: 16_000,
    },
  );
  rawMicro += result.rawMicro;
  files = ctx.files;
  const changed = [...new Set([...Object.keys(files), ...Object.keys(before)])].filter((p) => files[p] !== before[p]);
  const summary = summaryText(result.finalText);
  console.log(`   stopped: ${result.stopped ?? "finished"}, ${result.calls.length} model calls, raw cost so far $${(rawMicro / 1e6).toFixed(2)}`);
  console.log(`   summary: ${summary.replace(/\n/g, " / ").slice(0, 700)}`);
  history.push({ role: "user", content: [{ text: prompt }] }, { role: "assistant", content: [{ text: `${summary.slice(0, 1200)}\n(Changed files: ${changed.slice(0, 20).join(", ")})` }] });
  writeFileSync(`${OUT}/t${n}-files.json`, JSON.stringify(files, null, 1));
  return { result, changed, before };
}

const shot = async (name: string, actions: BrowserRequest["actions"], viewport = { width: 1280, height: 800 }) => {
  const r = await browser({ files, viewport, screenshot: true, actions });
  if (r.screenshot) writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.screenshot, "base64"));
  return r;
};

const siteFilesOf = (f: FileMap) => Object.keys(f).filter((p) => p.startsWith("src/") && p !== BRAND_FILE && !/deck|pitch|slides/i.test(p));
if (STEP === 1) {
// ── 1. Website ───────────────────────────────────────────────────────────────
await turn(1, PROMPTS[0]!);
const site = await shot("t1-site-desktop", []);
await shot("t1-site-mobile", [], { width: 390, height: 844 });
check("turn 1: the website renders with no errors", site.ok && site.rendered, { pageErrors: site.pageErrors.slice(0, 2), build: site.buildErrors.slice(0, 2) });
const kit1t = readBrand(files);
check("turn 1: the agent saved a brand kit (name, colours, fonts)", Boolean(kit1t && Object.keys(kit1t.colors).length >= 2 && (kit1t.fonts?.display || kit1t.fonts?.body)), kit1t);
save();
}
const kit1 = STEP === 1 ? readBrand(files) : readBrand(saved!.files);
const brandHexes = Object.values(kit1?.colors ?? {}).map((h) => h.toLowerCase());
if (STEP === 2) {
const siteFiles = siteFilesOf(files);
// ── 2. Pitch deck ────────────────────────────────────────────────────────────
await turn(2, PROMPTS[1]!);
const deckFile = Object.keys(files).find((p) => /deck|pitch|slides/i.test(p) && p.endsWith(".jsx"));
check("turn 2: a deck page was added", Boolean(deckFile), Object.keys(files).filter((p) => p.startsWith("src/pages")));
check("turn 2: the website is still there", siteFiles.every((p) => files[p] !== undefined), siteFiles.filter((p) => files[p] === undefined));
const home = await shot("t2-home-still", []);
check("turn 2: the home page still renders", home.ok && home.text.length > 100, home.text.slice(0, 120));
const deck = await shot("t2-deck-1", [{ type: "route", path: "/deck" }]);
check("turn 2: #/deck renders", deck.ok && deck.rendered && deck.text.length > 20, { errors: deck.pageErrors.slice(0, 2), text: deck.text.slice(0, 100) });
for (let i = 2; i <= 4; i++) await shot(`t2-deck-${i}`, [{ type: "route", path: "/deck" }, ...Array.from({ length: i - 1 }, () => ({ type: "press" as const, key: "ArrowRight" }))]);
const kit2 = readBrand(files);
const deckSrc = deckFile ? files[deckFile]! : "";
const usesBrand = brandHexes.some((h) => deckSrc.toLowerCase().includes(h)) || /var\(--|brand/i.test(deckSrc) || (kit1?.fonts?.display ? deckSrc.includes(kit1.fonts.display) : false) || /from ["'][./]+(brand|theme|lib\/brand|data)/.test(deckSrc);
check("turn 2: the deck uses the brand (same colours/fonts/theme)", usesBrand);
check("turn 2: the brand kit is unchanged", JSON.stringify(kit2) === JSON.stringify(kit1));
check("turn 2: the deck can be printed to PDF", /window\.print\(\)/.test(deckSrc) && /@page/.test(Object.values(files).join("\n")));
check("turn 2: no invented traction (placeholders or user facts only)", !/\$\d+(\.\d+)?\s?(m|million|k)\b.*(revenue|ARR)/i.test(deckSrc), null);

save();
}
if (STEP === 3) {
const deckFile = Object.keys(files).find((p) => /deck|pitch|slides/i.test(p) && p.endsWith(".jsx"));
const siteFiles = siteFilesOf(files);
// ── 3. Launch graphics ───────────────────────────────────────────────────────
const before3 = designs.length;
const t3 = await turn(3, PROMPTS[2]!);
const set = designs.slice(before3);
const formats = [...new Set(set.map((d) => d.format))];
check("turn 3: a set of launch graphics (3+ designs, 3+ formats)", set.length >= 3 && formats.length >= 3, set.map((d) => `${d.format} ${d.width}x${d.height}`));
const sources = Object.entries(files).filter(([p]) => p.startsWith("designs/") && p.endsWith(".html"));
const onBrand = sources.filter(([, s]) => brandHexes.some((h) => s.toLowerCase().includes(h)) || /var\(--brand-|var\(--font-/.test(s));
check("turn 3: every design uses the brand's colours or fonts", sources.length > 0 && onBrand.length === sources.length, sources.map(([p]) => p));
check("turn 3: the designs use the project's own logo or brand name", sources.every(([, s]) => /brand:(logo|icon)/.test(s) || (kit1 ? s.includes(kit1.name.split(/\s/)[0]!) : false)));
check("turn 3: the website and deck are untouched", (deckFile ? files[deckFile] === t3.before[deckFile] : true) && siteFiles.every((p) => files[p] === t3.before[p]), t3.changed);

save();
}
writeFileSync(`${OUT}/designs.json`, JSON.stringify(designs, null, 1));
console.log(`\nRaw model cost so far: $${(rawMicro / 1e6).toFixed(2)}. Renders in ${OUT}`);
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
