import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/monitoring.js", () => ({ emailIncident: vi.fn(), getIncident: vi.fn(), updateIncident: vi.fn(async () => ({ incidentId: "i1", status: "x" })) }));
const publish = vi.fn();
vi.mock("../lib/publish-project.js", () => ({ publishProject: (...a: unknown[]) => publish(...a) }));

const { finishMonitoring, incidentStatus } = await import("./monitoring-result.js");
const monitoring = await import("../lib/monitoring.js");

describe("the fix request", () => {
  it("isn't mistaken for a request to change nothing", async () => {
    const { monitoringPrompt } = await import("@codaq/core");
    const { wantsDocsOnly, wantsNoFileChanges } = await import("../agent/scope.js");
    const p = monitoringPrompt({ message: "Cannot read properties of undefined (reading 'price')", path: "/", count: 3, firstAt: "a", lastAt: "b" });
    expect(wantsNoFileChanges(p)).toBe(false);
    expect(wantsDocsOnly(p)).toBe(false);
  });
});

describe("incident outcome", () => {
  it("only counts a saved fix that passed its checks as fixed", () => {
    expect(incidentStatus({ version: 5, checksPassed: true, changedFiles: 2 })).toBe("fixed");
    expect(incidentStatus({ version: 5, checksPassed: false, changedFiles: 2 })).toBe("held");
    expect(incidentStatus({ heldDraftId: "d1", checksPassed: false, changedFiles: 2 })).toBe("held");
    expect(incidentStatus({ checksPassed: true, changedFiles: 0 })).toBe("no_change");
    expect(incidentStatus({ checksPassed: false, changedFiles: 1, stopped: "time" })).toBe("failed");
  });
});

describe("finishing an incident", () => {
  const base = { ownerSub: "u1", projectId: "p1", projectName: "Shop", ownerEmail: "a@b.c", version: 7, checksPassed: true, changedFiles: 1, summary: "Fixed the cart.", checks: ["Build: passed"], chargedMicro: 1_200_000 };

  it("publishes a passing fix when auto-publish is on", async () => {
    publish.mockResolvedValueOnce({ url: "https://apps/x/", slug: "x", version: 7 });
    await finishMonitoring({ ...base, monitoring: { incidentId: "i1", budgetMicro: 5e6, autoPublish: true } });
    expect(publish).toHaveBeenCalledWith("u1", "p1", "u1", "monitoring");
    expect(vi.mocked(monitoring.updateIncident).mock.calls.at(-1)?.[2]).toMatchObject({ status: "published", publishedVersion: 7, chargedMicro: 1_200_000 });
  });

  it("never publishes without auto-publish, or a fix that failed its checks", async () => {
    publish.mockClear();
    await finishMonitoring({ ...base, monitoring: { incidentId: "i1", budgetMicro: 5e6, autoPublish: false } });
    await finishMonitoring({ ...base, checksPassed: false, monitoring: { incidentId: "i1", budgetMicro: 5e6, autoPublish: true } });
    expect(publish).not.toHaveBeenCalled();
    expect(vi.mocked(monitoring.updateIncident).mock.calls.at(-1)?.[2]).toMatchObject({ status: "held" });
  });

  it("keeps the fix saved when the publish checks refuse it", async () => {
    publish.mockRejectedValueOnce(new Error("The security gate blocked it."));
    await finishMonitoring({ ...base, monitoring: { incidentId: "i1", budgetMicro: 5e6, autoPublish: true } });
    const patch = vi.mocked(monitoring.updateIncident).mock.calls.at(-1)?.[2];
    expect(patch).toMatchObject({ status: "fixed" });
    expect(patch?.summary).toMatch(/Auto-publish didn't go ahead: The security gate blocked it/);
    expect(monitoring.emailIncident).toHaveBeenCalled();
  });
});
