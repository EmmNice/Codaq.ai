import { describe, expect, it } from "vitest";
import { withTemplateHint } from "../worker/agent-run.js";
import { runTool, toolSpecs, type ToolContext } from "./tools.js";

const ctx = (files: Record<string, string> = {}): ToolContext => ({
  files,
  workspace: async () => {
    throw new Error("no workspace in tests");
  },
  browser: async () => {
    throw new Error("no browser in tests");
  },
  changed: new Set(),
  deleted: new Set(),
  read: new Set(),
  evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] },
  log: () => undefined,
});

describe("add_module and use_template tools", () => {
  it("are always offered", () => {
    const names = toolSpecs(ctx()).map((t) => t.toolSpec?.name);
    expect(names).toEqual(expect.arrayContaining(["add_module", "use_template"]));
  });
  it("add_module writes a module and its dependencies in one call and lists the secrets to ask for", async () => {
    const c = ctx({ "package.json": '{"name":"x","dependencies":{"react":"18.3.1"}}' });
    const r = await runTool("add_module", { modules: ["payments"] }, c);
    expect(r.ok).toBe(true);
    expect(c.files["server/payments/service.js"]).toContain("verifyPayment");
    expect(c.files["shared/money.js"]).toContain("formatMoney");
    expect(c.files["codaq.kit.json"]).toContain('"payments"');
    expect(c.changed.has("server/payments/routes.js")).toBe(true);
    expect((r.result as any).secrets.map((s: { name: string }) => s.name)).toContain("PAYSTACK_SECRET_KEY");
    expect((r.result as any).howToUse.payments.join(" ")).toMatch(/resolveCharge/);
    const bad = await runTool("add_module", { modules: ["stripe-magic"] }, c);
    expect(bad.result).toMatchObject({ ok: false });
  });
  it("use_template fills an empty project and refuses one with code", async () => {
    const c = ctx({});
    const r = await runTool("use_template", { template: "ajo-savings", appName: "Ajo Lagos" }, c);
    expect(r.result).toMatchObject({ ok: true, template: "ajo-savings@1.0.0" });
    expect(c.files["src/config.js"]).toContain('"Ajo Lagos"');
    expect(c.files["README.md"]).toMatch(/^# Ajo Circle/);
    const busy = ctx({ "src/App.jsx": "x".repeat(500), "src/a.jsx": "y".repeat(500), "src/b.jsx": "z".repeat(500) });
    expect((await runTool("use_template", { template: "online-store" }, busy)).result).toMatchObject({ ok: false });
  });
  it("new-project requests that fit a template get a hint; others don't", () => {
    expect(withTemplateHint("Build an ajo app for our church group", {}, "build")).toMatch(/use_template\("ajo-savings"\)/);
    expect(withTemplateHint("Build a snake game", {}, "build")).toBe("Build a snake game");
    expect(withTemplateHint("Build an online store", {}, "change")).toBe("Build an online store");
    const busy = { a: "x".repeat(300), b: "x".repeat(300), c: "x".repeat(300) };
    expect(withTemplateHint("Build an online store", busy, "build")).toBe("Build an online store");
  });
});
