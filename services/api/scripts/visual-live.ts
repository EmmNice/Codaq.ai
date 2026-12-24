/**
 * Live check of visual self-healing parts (costs about 2–4 cents of Bedrock usage):
 *  1. the real browser check (same code as the Lambda) on a page with known defects reports the
 *     clipped text and the wrapped button label, and the screenshot diff works;
 *  2. the Bedrock vision detector (REVIEW_MODEL) finds the defects on the real screenshots;
 *  3. the heal policy turns them into repair items, and judges a fixed version as an improvement.
 *
 *   AWS_REGION=us-east-1 npx tsx scripts/visual-live.ts
 *
 * Needs Bedrock access to the review model in the current AWS account. Writes nothing to AWS.
 */
import "@codaq/core/endpoints"; // Bedrock model IDs and prices, as the Lambdas load them
import { checkInBrowser } from "../src/agent/browser-check.js";
import { detectVisualDefects } from "../src/agent/visual-defects.js";
import { healFailures, judgeHeal } from "../src/agent/visual-heal.js";

const page = (fixed: boolean) => ({
  "index.html": '<!doctype html><html><head><title>Pricing</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
  "src/App.jsx": `export default function App() {
  const plans = [["Starter", "$9"], ["Professional", "$29"], ["Enterprise", "$99"]];
  return (
    <main className="mx-auto max-w-5xl p-10 font-sans">
      <h1 className="text-4xl font-bold text-slate-900">Simple pricing</h1>
      <p className="mt-2 text-slate-600">Pick the plan that fits your team.</p>
      <div className={"mt-10 grid gap-6 " + (${fixed ? "\"grid-cols-1 md:grid-cols-3\"" : "\"grid-cols-3\""})}>
        {plans.map(([name, price], i) => (
          <div key={name} className="rounded-2xl border border-slate-200 p-6 shadow-sm" style={${fixed ? "{}" : "{ marginTop: i === 1 ? 48 : 0 }"}}>
            <h2 className="${fixed ? "" : "h-6 w-24 overflow-hidden "}text-2xl font-semibold text-slate-900">{name} plan for growing teams</h2>
            <p className="mt-4 text-3xl font-bold">{price}<span className="text-base font-normal text-slate-500">/month</span></p>
            <button className="mt-6 ${fixed ? "w-full whitespace-nowrap" : "w-16"} rounded-lg bg-indigo-600 px-3 py-2 text-white">Start free trial</button>
          </div>
        ))}
      </div>
    </main>
  );
}
`,
});

let failures = 0;
const check = (ok: boolean, label: string, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail !== undefined ? `\n      ${JSON.stringify(detail).slice(0, 600)}` : ""}`);
  if (!ok) failures++;
};

const broken = page(false);
// One at a time: the Lambda's Chromium build unpacks itself on first launch.
const desk = await checkInBrowser({ files: broken, screenshot: true, audit: true });
const mob = await checkInBrowser({ files: broken, viewport: { width: 390, height: 844 }, screenshot: true, audit: true });
check(desk.rendered && desk.pageErrors.length === 0, "the broken fixture renders in the real browser check", { pageErrors: desk.pageErrors, consoleErrors: desk.consoleErrors });
const issues = desk.audit?.textIssues ?? [];
check(issues.some((t) => t.kind === "clipped"), "DOM audit: clipped heading text detected", issues);
check(issues.some((t) => t.kind === "wrapped" && /Start free trial/.test(t.text)), "DOM audit: wrapped button label detected", issues);

const report = await detectVisualDefects({ desktopPng: desk.screenshot!, mobilePng: mob.screenshot, pageText: desk.text });
check(Boolean(report), "Bedrock vision detector answered with valid JSON", report?.usage);
console.log("      defects:", JSON.stringify(report?.defects ?? [], null, 1).slice(0, 1500));
check((report?.defects.length ?? 0) > 0, "the detector found rendering defects on the broken page");
const textIssues = { desktop: issues, mobile: mob.audit?.textIssues ?? [] };
const items = healFailures(report?.defects ?? [], textIssues);
check(items.length > 0, `heal items for the agent (${items.length})`, items);

const good = page(true);
const desk2 = await checkInBrowser({ files: good, screenshot: true, audit: true, compareTo: desk.screenshot });
const mob2 = await checkInBrowser({ files: good, viewport: { width: 390, height: 844 }, screenshot: true, audit: true });
check(typeof desk2.diffRatio === "number" && desk2.diffRatio > 0 && desk2.diffRatio < 0.5, "screenshot diff between broken and fixed page", { diffRatio: desk2.diffRatio });
const after = await detectVisualDefects({ desktopPng: desk2.screenshot!, mobilePng: mob2.screenshot, pageText: desk2.text });
const afterItems = healFailures(after?.defects ?? [], { desktop: desk2.audit?.textIssues ?? [], mobile: mob2.audit?.textIssues ?? [] });
console.log("      after-fix items:", JSON.stringify(afterItems));
const verdict = judgeHeal({ failures: [], defectCount: items.length }, { failures: [], defectCount: afterItems.length, diffRatio: desk2.diffRatio ?? null });
check(verdict.verdict === "accept", "the fixed page is judged an improvement", verdict);
const same = judgeHeal({ failures: [], defectCount: items.length }, { failures: [], defectCount: items.length, diffRatio: 0 });
check(same.verdict === "revert", "an unchanged page would be reverted", same);

const cost = (report?.usage.chargeMicro ?? 0) + (after?.usage.chargeMicro ?? 0);
const raw = (report?.usage.rawMicro ?? 0) + (after?.usage.rawMicro ?? 0);
console.log(`\nBedrock raw cost ≈ $${(raw / 1e6).toFixed(4)} (customer charge at 3× ≈ $${(cost / 1e6).toFixed(4)})`);
console.log(failures ? `${failures} check(s) failed` : "Visual self-healing verified live");
process.exit(failures ? 1 : 0);
