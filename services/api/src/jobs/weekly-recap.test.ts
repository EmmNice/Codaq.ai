import { describe, expect, it } from "vitest";
import { describeWeek } from "./weekly-recap.js";

describe("weekly recap input", () => {
  it("groups the week's activity by project, with counts for the email", () => {
    const w = describeWeek([
      { kind: "project_created", projectId: "p1", projectName: "Maison Noir", createdAt: "2026-10-20T10:00:00Z" },
      { kind: "agent_task", projectId: "p1", projectName: "Maison Noir", detail: "Add a shopping cart", count: 4, createdAt: "2026-10-20T10:05:00Z" },
      { kind: "files_edited", projectId: "p1", createdAt: "2026-10-20T11:00:00Z" },
      { kind: "published", projectId: "p1", createdAt: "2026-10-21T09:00:00Z" },
      { kind: "agent_task", projectId: "p2", projectName: "Ledgerly", detail: "Build a dashboard", createdAt: "2026-10-22T09:00:00Z" },
    ]);
    expect(w.projects).toEqual(["Maison Noir", "Ledgerly"]);
    expect(w.text).toContain('asked the agent: "Add a shopping cart" (4 files changed)');
    expect(w.text).toContain("published it");
    expect(w.stats).toEqual(expect.arrayContaining([["Agent tasks", "2"], ["Projects created", "1"], ["Publishes", "1"]]));
    expect(w.stats.some(([k]) => k === "Editing sessions")).toBe(false);
  });
});
