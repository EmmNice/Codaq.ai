import { describe, expect, it } from "vitest";
import { listSpecs, markTaskDone, nextTask, parseTasks, runTaskPrompt, specName, specOfPaths } from "./specs.js";

const TASKS = `# Implementation plan

- [x] 1. Set up the bookings data model
  - Add the bookings table and seed data
  - _Requirements: 1.1, 1.2_
- [ ] 2. Booking form
  - [x] 2.1 Form fields with validation
    - _Requirements: 2.1_
  - [ ] 2.2 Submit and show the confirmation
    - _Requirements: 2.2, 2.3_
- [ ] 3. **Owner dashboard** list
  - _Requirements: 3.1_
Some note that isn't a task.
`;

describe("spec tasks", () => {
  it("parses ids, titles, done state, nesting and linked requirements", () => {
    const t = parseTasks(TASKS);
    expect(t.map((x) => [x.id, x.done, x.sub])).toEqual([
      ["1", true, false],
      ["2", false, false],
      ["2.1", true, true],
      ["2.2", false, true],
      ["3", false, false],
    ]);
    expect(t[0]!.requirements).toEqual(["1.1", "1.2"]);
    expect(t[3]!.requirements).toEqual(["2.2", "2.3"]);
    expect(t[4]!.title).toBe("Owner dashboard list");
  });

  it("next task is the first open leaf: a parent's open sub-task before the parent", () => {
    expect(nextTask(parseTasks(TASKS))?.id).toBe("2.2");
    const allSubsDone = markTaskDone(TASKS, "2.2");
    expect(nextTask(parseTasks(allSubsDone))?.id).toBe("2");
    const done = ["2", "2.2", "3"].reduce(markTaskDone, TASKS);
    expect(nextTask(parseTasks(done))).toBeNull();
  });

  it("numbers unnumbered checkboxes in order", () => {
    expect(parseTasks("- [ ] Write the API\n- [X] Add tests").map((x) => [x.id, x.title, x.done])).toEqual([
      ["1", "Write the API", false],
      ["2", "Add tests", true],
    ]);
  });

  it("ticks only the task asked for", () => {
    const out = markTaskDone(TASKS, "3");
    expect(out).toContain("- [x] 3. **Owner dashboard** list");
    expect(out).toContain("- [ ] 2. Booking form");
  });
});

describe("specs in a project", () => {
  it("lists each spec folder with progress and ignores other files", () => {
    const files = {
      ".codaq/specs/bookings/requirements.md": "# Requirements",
      ".codaq/specs/bookings/design.md": "# Design",
      ".codaq/specs/bookings/tasks.md": TASKS,
      ".codaq/specs/payments/requirements.md": "# Requirements",
      ".codaq/specs/stray.md": "not a spec",
      "src/App.jsx": "",
    };
    const specs = listSpecs(files);
    expect(specs.map((s) => [s.name, s.done, s.total, s.next?.id, s.hasDesign, s.hasTasks])).toEqual([
      ["bookings", 2, 5, "2.2", true, true],
      ["payments", 0, 0, undefined, false, false],
    ]);
  });

  it("finds the spec a reply changed, names specs and builds run prompts", () => {
    expect(specOfPaths(["src/App.jsx", ".codaq/specs/table-booking/tasks.md"])).toBe("table-booking");
    expect(specOfPaths(["src/App.jsx"])).toBeNull();
    expect(specName("Table booking & deposits for Rosie's Café!")).toBe("table-booking-deposits-for-rosies");
    expect(runTaskPrompt("bookings", { id: "2.2", title: "Submit" })).toBe('Run task 2.2 of the "bookings" spec (.codaq/specs/bookings/tasks.md): Submit');
  });
});

import { isLookupThenChange } from "./router.js";
describe("lookup-then-change routing", () => {
  it("treats 'look it up, then change the project' as work", () => {
    expect(isLookupThenChange("Search the web for the current recommended way to add Tailwind CSS to a Vite project, then add a short 'Setup notes' section to the README.md. Don't change the app's code.")).toBe(true);
    expect(isLookupThenChange("Read https://example.com/Node.gitignore and add a .gitignore to this project with the parts that apply")).toBe(true);
    expect(isLookupThenChange("Check the Stripe docs and update the checkout code to the new API")).toBe(true);
  });
  it("leaves plain questions alone", () => {
    expect(isLookupThenChange("What is the latest version of React?")).toBe(false);
    expect(isLookupThenChange("Can you search the web?")).toBe(false);
    expect(isLookupThenChange("How do I read a file and add it to the project?")).toBe(false);
  });
});

import { decideRoute, isContinueRequest } from "./router.js";
describe("continue after an unfinished task", () => {
  it("recognises continue requests, not other messages", () => {
    for (const p of ["Continue", "continue please", "ok, carry on", "keep going", "Finish it", "try again", "resume where you stopped"]) expect(isContinueRequest(p), p).toBe(true);
    for (const p of ["Can you continue to support Go?", "continuous deployment setup", "Add a footer"]) expect(isContinueRequest(p), p).toBe(false);
  });
  it("routes 'Continue' to the agent after a task stopped at its credit budget, even if the classifier says conversation", () => {
    const previous = { user: "Build a CRM", assistant: "This task reached its credit budget before it was finished. What it did is saved as version 4; ask Codaq to continue and it will pick up from there.", intent: "build" as const };
    const r = decideRoute({ plan: "PRO", classifierOutput: "conversation light", prompt: "Continue", fileCount: 12, previous });
    expect(r.mode).toBe("agent");
    expect(r.intent).toBe("build");
  });
});
