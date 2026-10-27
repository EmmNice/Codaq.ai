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
  it("the last part is told to wrap up and say what's left", () => {
    expect(handoffText({ ...base, part: 2 })).toMatch(/last part/);
  });
  it("stays short on a huge task", () => {
    const t = handoffText({ ...base, changed: Array.from({ length: 500 }, (_, i) => `src/f${i}.jsx`), activity: Array.from({ length: 300 }, (_, i) => "x".repeat(190) + i) });
    expect(t.length).toBeLessThanOrEqual(6_000);
    expect(t).toMatch(/and 440 more/);
  });
  it("continues only real agent work that ran out of time, within the part limit", () => {
    const ok = { enabled: true, stopped: "time", part: 1, maxParts: 3, agent: true, readOnly: false, securityOnly: false, progress: true };
    expect(shouldContinue(ok)).toBe(true);
    expect(shouldContinue({ ...ok, enabled: false })).toBe(false);
    expect(shouldContinue({ ...ok, stopped: "user" })).toBe(false);
    expect(shouldContinue({ ...ok, stopped: "budget" })).toBe(false);
    expect(shouldContinue({ ...ok, part: 3 })).toBe(false);
    expect(shouldContinue({ ...ok, readOnly: true })).toBe(false);
    expect(shouldContinue({ ...ok, securityOnly: true })).toBe(false);
    expect(shouldContinue({ ...ok, progress: false })).toBe(false);
  });
});
