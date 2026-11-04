import { afterEach, describe, expect, it, vi } from "vitest";
import { typosquatOf, vetDependencies } from "./packages.js";

function mockRegistry(known: Record<string, { latest: string; deprecated?: string }>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const name = decodeURIComponent(url.replace("https://registry.npmjs.org/", ""));
      const pkg = known[name];
      if (!pkg) return new Response("{}", { status: 404 });
      return new Response(
        JSON.stringify({ "dist-tags": { latest: pkg.latest }, versions: { [pkg.latest]: { deprecated: pkg.deprecated } }, time: {} }),
        { status: 200 },
      );
    }),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("dependency vetting", () => {
  it("detects typosquats of popular packages", () => {
    expect(typosquatOf("reactt", ["react"])).toBe("react");
    expect(typosquatOf("expres", ["express"])).toBe("express");
    expect(typosquatOf("react", ["react"])).toBeNull();
    expect(typosquatOf("zustand-extra", ["zustand"])).toBeNull();
  });

  it("flags packages that don't exist and pins floating versions", async () => {
    mockRegistry({ react: { latest: "18.3.1" }, "lucide-react": { latest: "0.460.0" } });
    const { findings, patched } = await vetDependencies({
      "package.json": JSON.stringify({ dependencies: { react: "^18.3.1", "lucide-react": "latest", "super-ai-helper-x": "^1.0.0" } }),
    });
    expect(findings.map((f) => f.rule)).toEqual(["deps.not-found"]);
    expect(JSON.parse(patched["package.json"]!).dependencies["lucide-react"]).toBe("^0.460.0");
  });

  it("flags non-registry sources and invalid names", async () => {
    mockRegistry({});
    const { findings } = await vetDependencies({
      "package.json": JSON.stringify({ dependencies: { evil: "git+https://example.com/evil.git", "Bad Name": "1.0.0" } }),
    });
    expect(findings.map((f) => f.rule).sort()).toEqual(["deps.invalid-name", "deps.non-registry"]);
  });

  it("does not block when the registry is unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    const { findings } = await vetDependencies({ "package.json": JSON.stringify({ dependencies: { react: "^18.3.1" } }) });
    expect(findings).toEqual([]);
  });
});
