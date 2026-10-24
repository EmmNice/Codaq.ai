import { describe, expect, it, vi } from "vitest";
import { runTool, toolSpecs, type ToolContext } from "./tools.js";

const ctx = (media?: ToolContext["media"]): ToolContext => ({
  files: {},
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
  media,
});

const names = (c?: ToolContext) => toolSpecs(c).map((t) => t.toolSpec?.name);

describe("generate_image tool", () => {
  it("is not offered (or runnable) without the capability", async () => {
    expect(names(ctx())).not.toContain("generate_image");
    expect(names()).not.toContain("generate_image");
    const r = await runTool("generate_image", { prompt: "a sunlit linen dress on a model", aspectRatio: "4:5" }, ctx());
    expect(r.ok).toBe(false);
  });

  it("is offered and returns the stored URL when available", async () => {
    let left = 2;
    const generateImage = vi.fn().mockImplementation(async () => {
      left--;
      return { url: "https://cdn.example/p/x/abc.webp" };
    });
    const c = ctx({ generateImage, imagesLeft: () => left });
    expect(names(c)).toContain("generate_image");
    const r = await runTool("generate_image", { prompt: "editorial photo of a linen summer dress, Lisbon street", aspectRatio: "4:5", section: "hero" }, c);
    expect(r.result).toMatchObject({ ok: true, url: "https://cdn.example/p/x/abc.webp", imagesLeft: 1 });
    expect(generateImage).toHaveBeenCalledWith({ prompt: "editorial photo of a linen summer dress, Lisbon street", negativePrompt: undefined, aspectRatio: "4:5" });
  });

  it("refuses logos/text and stops at the per-task cap", async () => {
    const generateImage = vi.fn();
    const r1 = await runTool("generate_image", { prompt: "a minimalist logo for Ledgerly fintech", aspectRatio: "1:1" }, ctx({ generateImage, imagesLeft: () => 3 }));
    expect(r1.result).toMatchObject({ ok: false });
    const r2 = await runTool("generate_image", { prompt: "a cosy cafe interior at dusk", aspectRatio: "16:9" }, ctx({ generateImage, imagesLeft: () => 0 }));
    expect(r2.result).toMatchObject({ ok: false });
    expect(generateImage).not.toHaveBeenCalled();
  });

  it("reports generation failures as data", async () => {
    const generateImage = vi.fn().mockRejectedValue(new Error("The image model declined this prompt."));
    const r = await runTool("generate_image", { prompt: "a cosy cafe interior at dusk", aspectRatio: "16:9" }, ctx({ generateImage, imagesLeft: () => 3 }));
    expect(r.ok).toBe(false);
    expect(String(r.result.error)).toContain("declined");
  });
});

describe("create_logo tool", () => {
  const kit = {
    logo: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 40"><text x="0" y="30">Acme</text></svg>',
    logoDark: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 40"><text x="0" y="30" fill="#fff">Acme</text></svg>',
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30"/></svg>',
    palette: [{ name: "Primary", hex: "#112233" }],
    fontSuggestion: "Inter",
    rationale: "Simple.",
    review: { score: 9, problems: [], rounds: 1 },
  };

  it("is hidden without the capability", () => {
    expect(names(ctx())).not.toContain("create_logo");
  });

  it("writes the kit files and links the favicon", async () => {
    const c = ctx({ createLogo: vi.fn().mockResolvedValue(kit) });
    c.files["index.html"] = "<html><head><title>x</title></head><body></body></html>";
    expect(names(c)).toContain("create_logo");
    const r = await runTool("create_logo", { brand: "Acme", description: "Anvils for coyotes" }, c);
    expect(r.ok).toBe(true);
    expect(c.files["src/brand/logo.svg"]).toBe(kit.logo);
    expect(c.files["public/favicon.svg"]).toBe(kit.icon);
    expect(c.files["index.html"]).toContain('rel="icon"');
    expect(c.changed.has("src/brand/icon.svg")).toBe(true);
  });
});
