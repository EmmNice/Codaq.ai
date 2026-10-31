import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/db.js", () => ({ ddb: { send: vi.fn() }, newId: () => "id", nowIso: () => "2026-10-29T00:00:00Z" }));
vi.mock("../lib/live.js", () => ({ startLive: vi.fn() }));
vi.mock("../lib/ws.js", () => ({ sendTo: vi.fn() }));
vi.mock("../lib/env.js", () => ({ env: { tableName: "t", required: () => "fn" } }));

const { costEstimate, goalOf, phaseDesignRequest, phaseRunBrief, phaseTestLines, phaseTestRequest, retryDelayMs, scopeDesignReview } = await import("./phased.js");
const { defaultPhases, estimateSize, initialSpec, markPhaseDone, parsePhases } = await import("@codaq/core");

const spec = markPhaseDone(initialSpec("A clinic system for a small private clinic.", defaultPhases(estimateSize("Build a complete clinic management system with patients, appointments, billing, staff roles, and reports."))), 1);
const phases = parsePhases(spec);

describe("phase briefs", () => {
  it("a phase gets SPEC.md and builds only itself; Codaq (not the model) ticks it", () => {
    const b = phaseRunBrief(phases[1]!, phases, spec, { "src/App.jsx": "export default function App(){}" });
    expect(b).toContain("Phase 2 of 6: Patients");
    expect(b).toContain("Already built and tested: Phase 1 Foundation");
    expect(b).toContain("Build ONLY Phase 2");
    expect(b).toContain("Don't tick the phase");
    expect(b).toContain("## Phases");
    expect(b).toContain("src/App.jsx");
  });

  it("the tester checks this phase and every earlier one", () => {
    const r = phaseTestRequest(goalOf(spec), phases[2]!, phases);
    expect(r).toContain("A clinic system for a small private clinic.");
    expect(r).toMatch(/Foundation[\s\S]*Patients[\s\S]*Appointments/);
    // Later phases appear only as "not built yet, don't test them".
    expect(r.split("Not built yet")[0]).not.toContain("Billing");
    expect(r).toMatch(/Not built yet \(later phases; don't test them\): .*Billing/);
    const withLogin = phaseTestRequest(goalOf(spec), phases[0]!, phases, `${spec.replace("## Key decisions", "## Key decisions\n- Demo staff account: reception@clinic.test / clinic123.")}`);
    expect(withLogin).toContain("reception@clinic.test / clinic123");
  });
});

describe("phase design request", () => {
  it("lists only what's built, and says later phases are expected to be missing", () => {
    const r = phaseDesignRequest(phases[1]!, phases);
    expect(r).toMatch(/Foundation[\s\S]*Patients/);
    expect(r.split("Not built yet")[0]).not.toContain("Billing");
    expect(r).toMatch(/Not built yet, on purpose .*Billing/);
    expect(phaseDesignRequest(phases.at(-1)!, phases)).toContain("This is the last phase");
  });
});

describe("phase results and limits", () => {
  it("test lines come from the platform's checks", () => {
    const lines = phaseTestLines(
      { ok: false, failures: ["Booking form doesn't save"], report: { build: [], browser: { rendered: true, pageErrors: [], mobileOverflowPx: 0 }, backend: { ran: true, failures: [] } } },
      { results: [{ feature: "Add a patient", works: true }, { feature: "Book an appointment", works: false }] },
    );
    expect(lines).toEqual([
      "Build: passed",
      "App loads in a browser: yes, no errors; phone layout fits",
      "Tested like a visitor (this phase and earlier ones): 1 of 2 features work; not yet: Book an appointment",
      "Server: starts and its endpoints respond",
      "Still failing: Booking form doesn't save",
    ]);
  });

  it("retries back off and the cost warning compares with the balance", () => {
    expect([1, 2, 3, 4, 5, 6].map(retryDelayMs)).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
    expect(costEstimate(6, 300_000_000).text).toMatch(/\$48\.00-\$120\.00 .*about 40% of your balance/);
    expect(costEstimate(6, 50_000_000).text).toMatch(/more than your balance/);
  });
});

describe("design review scoped to the phase", () => {
  const phases = [
    { n: 1, title: "Foundation", detail: "sign-in, roles, app shell", done: true },
    { n: 2, title: "Products", detail: "product catalogue", done: true },
    { n: 3, title: "Suppliers", detail: "supplier directory", done: false },
    { n: 4, title: "Stock movements", detail: "record stock in and out", done: false },
    { n: 5, title: "Reports", detail: "sales and stock reports", done: false },
  ];
  it("drops problems about later phases and passes a close review", () => {
    const r = scopeDesignReview({ overall: 7.0, passed: false, problems: ["The sidebar has no Stock Movements item.", "There is no Reports page yet."] }, phases[2]!, phases, 7.5);
    expect(r).toMatchObject({ passed: true, problems: [], dropped: ["The sidebar has no Stock Movements item.", "There is no Reports page yet."] });
  });
  it("keeps problems about this phase's own work", () => {
    const r = scopeDesignReview({ overall: 6.5, passed: false, problems: ["The supplier form overflows on mobile.", "No Reports page."] }, phases[2]!, phases, 7.5);
    expect(r.passed).toBe(false);
    expect(r.problems).toEqual(["The supplier form overflows on mobile."]);
  });
  it("doesn't pass a weak review just because problems were about later phases", () => {
    expect(scopeDesignReview({ overall: 5.0, passed: false, problems: ["No Reports page."] }, phases[2]!, phases, 7.5).passed).toBe(false);
  });
});
