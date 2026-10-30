import { describe, expect, it } from "vitest";
import { handoffText, shouldContinue } from "./handoff.js";

const base = { part: 1, maxParts: 3, plan: ["Layout and navigation", "Shipments table", "Drivers page"], finalText: "<summary>Built the layout and the shipments table.</summary>", changed: ["src/App.jsx", "src/pages/Shipments.jsx"], deleted: [], activity: ["Wrote src/App.jsx", "Wrote src/pages/Shipments.jsx"], failures: ["The app renders nothing"], unread: ["Make the sidebar dark"] };

describe("long-task hand-off", () => {
  it("tells the next part what's done, what's left and what the user asked meanwhile", () => {
    const t = handoffText(base);
    expect(t).toContain("part 2 of up to 3");
    expect(t).toContain("3. Drivers page");
    expect(t).toContain("Built the layout and the shipments table.");
    expect(t).toContain("src/pages/Shipments.jsx");
    expect(t).toContain("The app renders nothing");
    expect(t).toContain("Make the sidebar dark");
    expect(t).toMatch(/summary> of the whole task/);
    expect(t).not.toContain("<summary>Built");
  });
  it("maps the files so the next part doesn't re-read everything", () => {
    const t = handoffText({ ...base, files: { "src/App.jsx": 'import x from "y";\nexport default function App() { return <Routes><Route path="/drivers" element={<D/>} /></Routes>; }', "src/pages/Shipments.jsx": "export function Shipments() {}\n", "package-lock.json": "{}" } });
    expect(t).toContain("src/App.jsx (2 lines; exports App; routes /drivers)");
    expect(t).toContain("src/pages/Shipments.jsx (2 lines; exports Shipments)");
    expect(t).not.toContain("package-lock.json (");
    expect(t).toMatch(/don't re-read files/);
  });
  it("preloads the working files (current contents, smallest first, within budget)", async () => {
    const { preloadFiles } = await import("./handoff.js");
    const files = { "src/a.jsx": "a", "src/big.jsx": "x".repeat(15_500), "package.json": "{}", "package-lock.json": "{}", "src/other.jsx": "o" };
    const r = preloadFiles(files, ["src/a.jsx", "src/big.jsx", "package-lock.json"]);
    expect(r.paths.sort()).toEqual(["package.json", "src/a.jsx"]);
    expect(r.text).toContain('<file path="src/a.jsx">\na\n</file>');
    expect(preloadFiles({}, ["x"]).text).toBe("");
  });
  it("the last part is told to wrap up and say what's left", () => {
    expect(handoffText({ ...base, part: 2 })).toMatch(/last part/);
  });
  it("stays short on a huge task", () => {
    const t = handoffText({ ...base, changed: Array.from({ length: 500 }, (_, i) => `src/f${i}.jsx`), activity: Array.from({ length: 300 }, (_, i) => "x".repeat(190) + i) });
    expect(t.length).toBeLessThanOrEqual(6_000);
    expect(t).toMatch(/and 440 more/);
  });
  it("continues only real agent work that ran out of time or part budget, within the part limit", () => {
    const ok = { enabled: true, stopped: "time", part: 1, maxParts: 3, agent: true, readOnly: false, securityOnly: false, progress: true, withinBudget: true };
    expect(shouldContinue(ok)).toBe(true);
    expect(shouldContinue({ ...ok, enabled: false })).toBe(false);
    expect(shouldContinue({ ...ok, stopped: "user" })).toBe(false);
    expect(shouldContinue({ ...ok, stopped: "budget" })).toBe(true); // this part's budget: the next part reserves its own, within the task cap
    expect(shouldContinue({ ...ok, part: 3 })).toBe(false);
    expect(shouldContinue({ ...ok, readOnly: true })).toBe(false);
    expect(shouldContinue({ ...ok, securityOnly: true })).toBe(false);
    expect(shouldContinue({ ...ok, progress: false })).toBe(false);
    expect(shouldContinue({ ...ok, withinBudget: false })).toBe(false);
  });
});

describe("resume note for 'continue'", () => {
  it("says why it stopped, keeps the goal and plan, and maps the files", async () => {
    const { resumeText } = await import("./handoff.js");
    const t = resumeText({ prompt: "Build a salon booking site", plan: ["Data", "Booking page", "Owner page"], finalText: "", changed: ["src/App.jsx"], deleted: [], activity: ["+ Wrote App.jsx"], failures: ["runtime error: x is undefined"], files: { "src/App.jsx": "export default function App() {}" }, why: "budget" });
    expect(t).toMatch(/reached its credit budget/);
    expect(t).toMatch(/don't start over/);
    expect(t).toContain("The task: Build a salon booking site");
    expect(t).toContain("2. Booking page");
    expect(t).toContain("src/App.jsx");
    expect(t).toContain("runtime error: x is undefined");
  });
});

describe("big builds", () => {
  it("continue in a fresh part when a part runs out of credit budget, not only time", async () => {
    const { shouldContinue } = await import("./handoff.js");
    const base = { enabled: true, part: 1, maxParts: 4, agent: true, readOnly: false, securityOnly: false, progress: true, withinBudget: true };
    expect(shouldContinue({ ...base, stopped: "budget" })).toBe(true);
    expect(shouldContinue({ ...base, stopped: "budget", withinBudget: false })).toBe(false);
    expect(shouldContinue({ ...base, stopped: "user" })).toBe(false);
  });
  it("drop 'nothing left to do' claims when the final check failed", async () => {
    const { withoutDoneClaims } = await import("./agent-run.js");
    const s = "Built the clinic app.\n\n**Still to do:**\n- None — the app is complete and working. All four screens are fully functional in demo mode.\n\nThe README has the demo logins.";
    const out = withoutDoneClaims(s);
    expect(out).not.toMatch(/None — the app is complete/);
    expect(out).not.toMatch(/fully functional/);
    expect(out).toContain("Built the clinic app.");
    expect(out).toContain("README has the demo logins");
  });
});
