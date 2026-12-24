import { describe, expect, it } from "vitest";
import { defaultPhases, estimateSize, initialSpec, logPhase, markPhaseDone, nextPhase, parsePhases, phaseStatus } from "./phases";

describe("size check", () => {
  it("a whole clinic system with five features is large", () => {
    const s = estimateSize("Build a complete clinic management system with patients, appointments, billing, staff roles, and reports.");
    expect(s.large).toBe(true);
    expect(s.modules).toEqual(["patients", "appointments", "billing", "staff roles", "reports"]);
  });

  it("everyday requests stay small (build in one go)", () => {
    for (const p of [
      "Build a landing page for a bakery in Lagos with a menu and WhatsApp order button.",
      "Build an online store with products, cart, and checkout.",
      "Build a dashboard showing sales charts and a customer table.",
      "Build a simple SaaS app with signup, login, and a user dashboard.",
      "Build a blog with an admin page for writing posts.",
      "make something nice",
      "Change the color theme to green.",
      // Four small parts of one screen, not four modules.
      "Create a kanban board with To do, Doing and Done columns, buttons to move cards between columns, saved in localStorage.",
      "Make a todo app with add, edit, delete and filter by done.",
      "A quiz app with 10 questions, a timer, a score and a results page.",
    ]) expect(estimateSize(p).large, p).toBe(false);
  });

  it("a system listing four modules is still large", () => {
    expect(estimateSize("Build a CRM with contacts, deals, tasks and reports.").large).toBe(true);
    expect(estimateSize("Build an inventory management system with products, suppliers, purchase orders and stock reports").large).toBe(true);
  });

  it("a school portal or ERP listing many modules is large; an existing big app getting one feature isn't", () => {
    expect(estimateSize("Build a school portal with students, teachers, classes, results, attendance and fees").large).toBe(true);
    expect(estimateSize("Build a school portal with students, teachers, classes, results, attendance and fees", 120).large).toBe(false);
  });
});

describe("SPEC.md phases", () => {
  const spec = initialSpec("A clinic system.", defaultPhases(estimateSize("Build a complete clinic management system with patients, appointments, billing, staff roles, and reports.")));

  it("foundation first (with sign-in and roles), one phase per feature, polish last", () => {
    const ph = parsePhases(spec);
    expect(ph.map((p) => p.title)).toEqual(["Foundation", "Patients", "Appointments", "Billing", "Reports", "Polish and deploy"]);
    expect(ph[0]!.detail).toMatch(/staff roles/);
    expect(ph.every((p) => !p.done)).toBe(true);
  });

  it("ticks a phase, logs it, and reports progress", () => {
    let md = markPhaseDone(spec, 1);
    md = markPhaseDone(md, 2);
    md = logPhase(md, 2, "Patients", ["Added the patients list and form", "Tests: 4/4 features work"]);
    md = logPhase(md, 2, "Patients", ["Replaced log entry"]);
    const ph = parsePhases(md);
    expect(ph.filter((p) => p.done).map((p) => p.n)).toEqual([1, 2]);
    expect(nextPhase(ph)?.n).toBe(3);
    expect(phaseStatus(ph, 3)).toBe("Phase 3 of 6 in progress. Phases 1-2 done.");
    expect(md.match(/### Phase 2 —/g)?.length).toBe(1);
    expect(md).toContain("- Replaced log entry");
    // Other lists in SPEC.md are never mistaken for phases.
    expect(parsePhases(`${md}\n## Pages and routes\n- [ ] 9. Not a phase`).length).toBe(6);
  });
});
