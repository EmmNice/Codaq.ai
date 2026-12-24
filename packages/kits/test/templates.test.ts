// Every template: builds in Codaq's preview builder, fits project limits, has a seed README and a
// kit manifest, uses the shared modules unchanged, and contains no secrets or placeholder text.
import { buildApp } from "@codaq/core/preview";
import { describe, expect, it } from "vitest";
import { applyModules, getModule, getTemplate, listTemplates, templateFiles } from "../src/index";

const EXPECTED = ["ajo-savings", "delivery-orders", "online-store", "pos-inventory", "school-portal", "service-booking"];

describe("template catalog", () => {
  it("has the six starter templates", () => {
    expect(listTemplates().map((t) => t.id).sort()).toEqual(EXPECTED);
  });
});

describe.each(EXPECTED)("template %s", (id) => {
  const files = templateFiles(id);
  const t = getTemplate(id)!;

  it("builds for preview and publish without errors", () => {
    for (const target of ["preview", "publish"] as const) {
      const out = buildApp(files, target);
      expect(out.errors, JSON.stringify(out.errors)).toEqual([]);
      expect(out.entry).toBeTruthy();
    }
  });
  it("fits Codaq's project limits (200 files, 200 KB per file, 2 MB total)", () => {
    expect(Object.keys(files).length).toBeLessThanOrEqual(200);
    for (const [p, c] of Object.entries(files)) expect(c.length, p).toBeLessThanOrEqual(200_000);
    expect(Object.values(files).reduce((s, c) => s + c.length, 0)).toBeLessThanOrEqual(2_000_000);
  });
  it("has a seed README, a kit manifest and a runnable server", () => {
    expect(files["README.md"]).toMatch(/^# /);
    expect(files["README.md"]).toMatch(/Go live|go live/);
    const kit = JSON.parse(files["codaq.kit.json"]!);
    expect(kit.template).toEqual({ id, version: t.version });
    for (const m of t.modules) expect(kit.modules[m]).toBe(getModule(m)!.version);
    const server = JSON.parse(files["server/package.json"]!);
    expect(server.scripts.start).toBe("node index.js");
    expect(files["server/index.js"]).toContain("export async function start");
    expect(t.customize.length).toBeGreaterThan(1);
  });
  it("ships the modules unchanged, so later module upgrades apply cleanly", () => {
    const again = applyModules(files, t.modules);
    expect(again.conflicts).toEqual([]);
    expect(again.added.filter((p) => p !== ".env.example")).toEqual([]);
  });
  it("contains no secrets, live keys, placeholder text or wildcard CORS", () => {
    const all = Object.entries(files).map(([p, c]) => `${p}\n${c}`).join("\n");
    expect(all).not.toMatch(/sk_live_[A-Za-z0-9]|FLWSECK-(?!\.\.\.)[A-Za-z0-9]{8}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY/);
    expect(all).not.toMatch(/lorem ipsum/i);
    expect(all).not.toMatch(/access-control-allow-origin["']?\s*[:,]\s*["']\*/i);
    expect(files[".env"]).toBeUndefined();
  });
  it("keeps the browser bundle light (no heavy UI, icon or date libraries)", () => {
    const pkg = JSON.parse(files["package.json"]!);
    expect(Object.keys(pkg.dependencies).sort()).toEqual(["react", "react-dom", "react-router-dom"]);
    const src = Object.entries(files).filter(([p]) => p.startsWith("src/")).reduce((s, [, c]) => s + c.length, 0);
    expect(src).toBeLessThan(160_000);
    expect(files["index.html"]).toContain('name="viewport"');
    expect(files["index.html"]).not.toMatch(/fonts\.googleapis|<img/);
  });
});
