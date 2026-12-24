import { describe, expect, it, vi } from "vitest";
import { createLogoKit, sanitizeSvg, sheetApp } from "./logo-kit.js";

const reply = (text: string) => ({ output: { message: { role: "assistant", content: [{ text }] } }, usage: { inputTokens: 1000, outputTokens: 500 } }) as never;
const svg = (t: string) => `<svg viewBox="0 0 10 10"><text>${t}</text></svg>`;
const draft = JSON.stringify({ logo: svg("A"), logoDark: svg("B"), icon: svg("C"), palette: [{ name: "P", hex: "#123456" }, { name: "bad", hex: "red" }], fontSuggestion: "Inter", rationale: "r" });

describe("sanitizeSvg", () => {
  it("strips scripts, handlers, external refs and foreignObject", () => {
    const s = sanitizeSvg(
      'junk <svg viewBox="0 0 1 1" onload="alert(1)"><script>alert(1)</script><foreignObject><div/></foreignObject><image href="https://x/y.png"/><a href="https://evil">x</a><rect fill="url(https://e/x)"/><use href="#ok"/></svg> trailing',
    )!;
    expect(s).not.toMatch(/script|onload|foreignObject|<image|https:\/\/evil|https:\/\/e\/x|<use/);
    expect(s.startsWith("<svg")).toBe(true);
    expect(s).toContain('xmlns="http://www.w3.org/2000/svg"');
  });
  it("rejects non-SVG", () => {
    expect(sanitizeSvg("<div>no</div>")).toBeNull();
  });
});

describe("createLogoKit", () => {
  it("stops after one round when the review passes, and meters both calls", async () => {
    const converse = vi.fn().mockResolvedValueOnce(reply(draft)).mockResolvedValueOnce(reply('{"score":9,"problems":[]}'));
    const kit = await createLogoKit({ brand: "Acme", description: "anvils" }, { converse, render: async () => "cG5n" });
    expect(converse).toHaveBeenCalledTimes(2);
    expect(kit.review).toEqual({ score: 9, problems: [], rounds: 1 });
    expect(kit.palette).toEqual([{ name: "P", hex: "#123456" }]);
    expect(kit.usage.calls).toBe(2);
    expect(kit.usage.chargeMicro).toBeGreaterThan(kit.usage.rawMicro);
  });

  it("runs a repair round with the reviewer's problems and keeps the better version", async () => {
    const better = JSON.stringify({ logo: svg("A2"), logoDark: svg("B2"), icon: svg("C2") });
    const converse = vi
      .fn()
      .mockResolvedValueOnce(reply(draft))
      .mockResolvedValueOnce(reply('{"score":6,"problems":["gap between r and l"]}'))
      .mockResolvedValueOnce(reply(better))
      .mockResolvedValueOnce(reply('{"score":8,"problems":[]}'));
    const kit = await createLogoKit({ brand: "Acme", description: "anvils" }, { converse, render: async () => "cG5n" });
    const fixPrompt = JSON.stringify(converse.mock.calls[2]![0].messages);
    expect(fixPrompt).toContain("gap between r and l");
    expect(kit.logo).toContain("A2");
    expect(kit.review.rounds).toBe(2);
  });

  it("renders a sheet that embeds all three SVGs", () => {
    const app = sheetApp({ logo: svg("L"), logoDark: svg("D"), icon: svg("I") });
    expect(app).toContain("export default function App");
    expect(app).toContain("<text>L</text>");
  });
});
