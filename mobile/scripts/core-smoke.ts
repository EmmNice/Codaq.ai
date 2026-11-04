/**
 * Integration check for @codaq/core inside a React Native bundle.
 *
 * `npm run verify:core` bundles this file with the app's Metro config (same resolver, same
 * Babel/Hermes transforms as the app), then runs the bundle in Node and in Hermes. It proves:
 *   - "@codaq/core" and "@codaq/core/preview" resolve through package.json "exports" to dist/,
 *   - the ESM ".js" specifiers inside dist resolve,
 *   - Sucrase transpiles JSX/TypeScript at runtime in the engine the app ships with.
 * It imports nothing from react-native, so it can run outside a device.
 */
import { formatUsd, PLANS, projectNameFromPrompt, SELECTABLE_MODELS, MIN_BALANCE_TO_GENERATE } from "@codaq/core";
import { buildApp, previewDocument } from "@codaq/core/preview";

declare const print: ((s: string) => void) | undefined; // Hermes CLI
const log = (s: string) => (typeof print === "function" ? print(s) : console.log(s));

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
};

// formatUsd relies on Intl (toLocaleString options). Hermes on Android/iOS has Intl; Hermes CLI
// builds for Linux/macOS hosts don't, so there the check can't be meaningful.
if (typeof Intl === "undefined") log(`SKIP formatUsd — this engine has no Intl (got ${formatUsd(20_000_000)}); device builds of Hermes include it`);
else check("formatUsd", formatUsd(20_000_000) === "$20.00", formatUsd(20_000_000));
check("plans", typeof PLANS.PRO.name === "string" && PLANS.PRO.priceMicro > 0 && PLANS.FREE.priceMicro === 0);
check("models", SELECTABLE_MODELS.length > 0, `${SELECTABLE_MODELS.length} selectable`);
check("min balance", MIN_BALANCE_TO_GENERATE === 100_000, String(MIN_BALANCE_TO_GENERATE));
check("naming", projectNameFromPrompt("Build a CRM for my agency") === "CRM for my agency", projectNameFromPrompt("Build a CRM for my agency"));

const files = {
  "index.html": "<!doctype html><html><head><title>Smoke</title></head><body><div id=\"root\"></div></body></html>",
  "src/main.tsx": [
    'import { createRoot } from "react-dom/client";',
    'import App from "./App";',
    'import "./index.css";',
    'createRoot(document.getElementById("root")!).render(<App />);',
  ].join("\n"),
  "src/App.tsx": [
    'import { useState } from "react";',
    'import { Counter } from "@/components/Counter";',
    "type Props = { title?: string };",
    'export default function App({ title = "Hi" }: Props) {',
    "  const [n, setN] = useState<number>(0);",
    "  return <main><h1>{title}</h1><Counter value={n} onInc={() => setN(n + 1)} /></main>;",
    "}",
  ].join("\n"),
  "src/components/Counter.tsx": [
    'import { Plus } from "lucide-react";',
    "export function Counter({ value, onInc }: { value: number; onInc: () => void }) {",
    "  return <button onClick={onInc}><Plus />{value}</button>;",
    "}",
  ].join("\n"),
  "src/index.css": "@tailwind base;\nbody { margin: 0 }",
};

const t0 = Date.now();
const build = buildApp(files, "preview");
const ms = Date.now() - t0;
check("build: no errors", build.errors.length === 0, JSON.stringify(build.errors));
check("build: entry", build.entry === "@app/src/main.tsx", String(build.entry));
const app = build.modules["@app/src/App.tsx"] ?? "";
check("sucrase: JSX transpiled", !app.includes("<main>") && /jsx|createElement/.test(app));
check("sucrase: types stripped", !app.includes(": Props") && !app.includes("useState<number>"));
check("imports: local alias rewritten", app.includes("@app/src/components/Counter.tsx"));
const counter = build.modules["@app/src/components/Counter.tsx"] ?? "";
check("imports: npm → esm.sh", counter.includes("https://esm.sh/lucide-react"));
const html = previewDocument(build, { reportErrors: true });
check("previewDocument", html.startsWith("<!doctype html>") && html.includes("importmap") && html.length > 2000, `${html.length} chars`);

const broken = buildApp({ "src/main.jsx": "const x = <div>;" }, "preview");
check("sucrase: syntax errors reported", broken.errors.length > 0, broken.errors[0]?.message.slice(0, 60));

const pub = buildApp({ ...files, "src/App.tsx": 'import { BrowserRouter } from "react-router-dom";\nexport default () => <BrowserRouter />;' }, "publish");
check("publish target: router adapted", (pub.modules["@app/src/App.tsx"] ?? "").includes("HashRouter"));

log(`build took ${ms}ms`);
log(failures.length ? `CORE SMOKE FAILED (${failures.length}): ${failures.join(", ")}` : "CORE SMOKE OK");
