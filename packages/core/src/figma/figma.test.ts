import { describe, expect, it } from "vitest";
import { buildApp } from "../preview/build.js";
import { parseAvt } from "../visual/avt.js";
import { componentName, figmaAppFiles, figmaHex, figmaToReact, fontsLink, imageRefs, inferStack, parseFigmaUrl, type FigmaNode } from "./index.js";

const bb = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const solid = (r: number, g: number, b: number, opacity?: number) => ({ type: "SOLID", color: { r, g, b, a: 1 }, ...(opacity !== undefined ? { opacity } : {}) });
const text = (id: string, characters: string, fontSize: number, extra: Partial<FigmaNode> = {}): FigmaNode => ({
  id,
  name: characters.slice(0, 10),
  type: "TEXT",
  characters,
  style: { fontFamily: "Inter", fontSize, fontWeight: 400, textAlignHorizontal: "LEFT" },
  fills: [solid(0.07, 0.07, 0.07)],
  absoluteBoundingBox: bb(0, 0, 100, fontSize * 1.4),
  ...extra,
});

const CARD: FigmaNode = {
  id: "1:1",
  name: "Pricing card",
  type: "FRAME",
  layoutMode: "VERTICAL",
  itemSpacing: 16,
  paddingTop: 24,
  paddingBottom: 24,
  paddingLeft: 32,
  paddingRight: 32,
  counterAxisAlignItems: "CENTER",
  primaryAxisAlignItems: "MIN",
  cornerRadius: 12,
  fills: [solid(1, 1, 1)],
  strokes: [solid(0.9, 0.9, 0.9)],
  strokeWeight: 1,
  effects: [{ type: "DROP_SHADOW", radius: 12 }],
  absoluteBoundingBox: bb(0, 0, 360, 400),
  children: [
    text("1:2", "Pro plan", 32, { style: { fontFamily: "Inter", fontSize: 32, fontWeight: 700 } }),
    text("1:3", "Everything you need {to} <grow>\nand more", 16),
    {
      id: "1:4",
      name: "Features",
      type: "FRAME",
      layoutMode: "HORIZONTAL",
      layoutWrap: "WRAP",
      itemSpacing: 8,
      counterAxisSpacing: 12,
      layoutSizingHorizontal: "FILL",
      layoutSizingVertical: "HUG",
      absoluteBoundingBox: bb(32, 150, 296, 60),
      children: [text("1:5", "Fast", 14), text("1:6", "Secure", 14), { id: "1:9", name: "hidden", type: "TEXT", visible: false, characters: "nope" }],
    },
    {
      id: "1:7",
      name: "Button / Primary",
      type: "INSTANCE",
      layoutMode: "HORIZONTAL",
      paddingLeft: 20,
      paddingRight: 20,
      paddingTop: 10,
      paddingBottom: 10,
      primaryAxisAlignItems: "CENTER",
      counterAxisAlignItems: "CENTER",
      cornerRadius: 8,
      layoutSizingHorizontal: "FILL",
      fills: [solid(0.39, 0.4, 0.95)],
      absoluteBoundingBox: bb(32, 300, 296, 44),
      children: [text("1:8", "Get started", 16, { fills: [solid(1, 1, 1)], style: { fontSize: 16, fontWeight: 600 } })],
    },
    {
      id: "1:10",
      name: "Icon",
      type: "VECTOR",
      absoluteBoundingBox: bb(0, 0, 24, 24),
      fills: [solid(0, 0, 0)],
      fillGeometry: [{ path: "M0 0L24 0L24 24Z", windingRule: "NONZERO" }, { path: "M0 0\"/><script>alert(1)</script>", windingRule: "NONZERO" }],
    },
  ],
};

describe("parseFigmaUrl", () => {
  it("accepts figma file/design/proto links with an optional node id", () => {
    expect(parseFigmaUrl("https://www.figma.com/design/AbCdEf1234567890/My-App?node-id=12-34&t=x")).toEqual({ fileKey: "AbCdEf1234567890", nodeId: "12:34" });
    expect(parseFigmaUrl("https://figma.com/file/AbCdEf1234567890/x")).toEqual({ fileKey: "AbCdEf1234567890", nodeId: null });
    expect(parseFigmaUrl("https://www.figma.com/proto/AbCdEf1234567890?node-id=1%3A2")).toEqual({ fileKey: "AbCdEf1234567890", nodeId: "1:2" });
  });
  it("rejects other hosts, schemes and malformed ids", () => {
    for (const bad of [
      "http://www.figma.com/design/AbCdEf1234567890/x",
      "https://figma.com.evil.io/design/AbCdEf1234567890/x",
      "https://evil.io/figma.com/design/AbCdEf1234567890",
      "https://www.figma.com:8443/design/AbCdEf1234567890/x",
      "https://user@www.figma.com/design/AbCdEf1234567890/x",
      "https://www.figma.com/community/file/123",
      "https://www.figma.com/design/AbCdEf1234567890/x?node-id=1-2;rm",
      "not a url",
    ]) expect(parseFigmaUrl(bad)).toBeNull();
  });
});

describe("figmaToReact", () => {
  const conv = figmaToReact(CARD);

  it("maps auto layout to flex with gap, padding, alignment and sizing", () => {
    expect(conv.component).toBe("PricingCard");
    expect(conv.code).toContain('<div className="flex flex-col gap-4 py-6 px-8 items-center w-full max-w-[360px] mx-auto bg-white border border-[#e6e6e6] rounded-xl shadow-md">');
    expect(conv.code).toContain('className="flex flex-row flex-wrap gap-x-2 gap-y-3 items-start w-full"');
    expect(conv.code).toContain('<button type="button" className="flex flex-row py-2.5 px-5 justify-center items-center w-full bg-[#6366f2] rounded-lg">');
  });

  it("maps text to semantic headings and paragraphs with escaped content", () => {
    expect(conv.code).toContain('<h1 className="text-4xl font-bold font-[Inter] text-[#121212] whitespace-nowrap">Pro plan</h1>'.replace("text-4xl", "text-[32px]"));
    expect(conv.code).toContain('{"Everything you need {to} <grow>"}<br />and more');
    expect(conv.code).toContain(">Get started</p>");
    expect(conv.code).not.toContain("nope");
    expect(conv.fonts).toEqual(["Inter"]);
  });

  it("renders vectors as inline SVG and drops unsafe path data", () => {
    expect(conv.code).toContain('<path d="M0 0L24 0L24 24Z" fill="#000000" />');
    expect(conv.code).not.toContain("script");
    expect(conv.stats.vectors).toBe(1);
  });

  it("is valid TSX that the visual editor can read and the preview can build", () => {
    expect(() => parseAvt("src/figma/PricingCard.tsx", conv.code)).not.toThrow();
    const files = figmaAppFiles(conv, "Pricing");
    const build = buildApp(files, "preview");
    expect(build.errors).toEqual([]);
    expect(files["index.html"]).toContain("fonts.googleapis.com/css2?family=Inter");
    expect(Object.keys(files).sort()).toEqual(["index.html", "package.json", "src/App.tsx", "src/figma/PricingCard.tsx", "src/main.tsx"]);
  });

  it("infers a stack for frames without auto layout, and positions overlapping layers", () => {
    const stack: FigmaNode = {
      id: "2:1",
      name: "Hero",
      type: "FRAME",
      absoluteBoundingBox: bb(0, 0, 400, 300),
      children: [text("2:3", "Second", 16, { absoluteBoundingBox: bb(20, 120, 200, 22) }), text("2:2", "First", 32, { absoluteBoundingBox: bb(20, 40, 200, 44) })],
    };
    const c = figmaToReact(stack);
    expect(c.stats.inferredStacks).toBe(1);
    expect(c.code.indexOf("First")).toBeLessThan(c.code.indexOf("Second"));
    expect(c.code).toContain("<section");
    expect(c.code).toContain("flex flex-col gap-9");

    const overlap: FigmaNode = { ...stack, children: [text("3:1", "A", 16, { absoluteBoundingBox: bb(10, 10, 100, 40) }), text("3:2", "B", 16, { absoluteBoundingBox: bb(20, 20, 100, 40) })] };
    const o = figmaToReact(overlap);
    expect(o.stats.absolute).toBe(1);
    expect(o.code).toContain("absolute left-[10px] top-[10px]");
    // a fixed canvas scrolls inside itself on small screens instead of widening the page
    expect(o.code).toContain("max-w-full overflow-x-auto");
    expect(o.warnings.join(" ")).toMatch(/positioned absolutely/);
  });

  it("maps grid layout, inputs, image fills and limits", () => {
    const grid: FigmaNode = {
      id: "4:1",
      name: "Gallery",
      type: "FRAME",
      layoutMode: "GRID",
      gridColumnCount: 3,
      gridRowGap: 16,
      gridColumnGap: 24,
      absoluteBoundingBox: bb(0, 0, 900, 600),
      children: [
        { id: "4:2", name: "Photo", type: "RECTANGLE", fills: [{ type: "IMAGE" }], absoluteBoundingBox: bb(0, 0, 280, 200) },
        { id: "4:3", name: "Search input", type: "FRAME", absoluteBoundingBox: bb(0, 0, 280, 40), children: [text("4:4", 'Search "here"', 14)] },
      ],
    };
    const g = figmaToReact(grid);
    expect(g.code).toContain("grid grid-cols-3 gap-x-6 gap-y-4");
    expect(g.code).toContain('role="img" aria-label="Photo"');
    expect(g.code).toContain('<input type="text" defaultValue="Search here" aria-label="Search input" className="w-[280px] h-[40px]');
    expect(g.warnings.join(" ")).toMatch(/placeholders/);

    let deep: FigmaNode = text("d", "leaf", 12);
    for (let i = 0; i < 50; i++) deep = { id: `d${i}`, name: "f", type: "FRAME", layoutMode: "VERTICAL", children: [deep] };
    expect(figmaToReact(deep).warnings.join(" ")).toMatch(/larger than/);
  });

  it("real-file regressions (World Peas cart): placed frames stay absolute, nav links push right, fields keep their icon, dividers show", () => {
    const t = (id: string, chars: string, x: number, y: number, w: number, h = 21): FigmaNode => ({ id, name: chars, type: "TEXT", characters: chars, style: { fontSize: 16, lineHeightPx: 20.8 }, absoluteBoundingBox: bb(x, y, w, h) });
    const page: FigmaNode = {
      id: "p", name: "Shopping cart", type: "FRAME", fills: [solid(1, 1, 1)], clipsContent: true, absoluteBoundingBox: bb(0, 0, 1440, 1024),
      children: [
        { id: "card", name: "Tomato", type: "FRAME", absoluteBoundingBox: bb(96, 301, 821, 159), children: [
          t("a", "Heirloom tomato", 280, 325, 162, 26),
          t("b", "$5.99", 836, 325, 57, 26),
          { id: "f", name: "Input field", type: "FRAME", absoluteBoundingBox: bb(280, 396, 128, 40), children: [t("c", "1 lb", 296, 406, 26), { id: "i", name: "Icon", type: "FRAME", absoluteBoundingBox: bb(368, 400, 32, 32), children: [] }] },
        ] },
        { id: "head", name: "Page heading", type: "FRAME", absoluteBoundingBox: bb(0, 112, 1440, 149), children: [
          t("h", "Basket", 96, 168, 181, 77),
          { id: "l", name: "Divider", type: "LINE", strokes: [solid(0.9, 0.9, 0.9)], strokeWeight: 2, absoluteBoundingBox: bb(96, 261, 1248, 0) },
        ] },
        { id: "nav", name: "Navigation", type: "FRAME", absoluteBoundingBox: bb(0, 0, 1440, 112), children: [t("logo", "World Peas", 96, 41, 151, 32), t("s", "Shop", 744, 46, 39), t("n", "Newstand", 831, 46, 77), t("w", "Who we are", 956, 46, 90), t("m", "My profile", 1094, 46, 76), { id: "cb", name: "Cart button", type: "FRAME", absoluteBoundingBox: bb(1218, 32, 126, 48), children: [t("bt", "Basket (3)", 1241, 46, 80)] }] },
      ],
    };
    const c = figmaToReact(page).code;
    expect(c).not.toMatch(/absolute[^"]*\brelative\b|\brelative\b[^"]*\babsolute/);
    expect(c).toMatch(/<p className="ml-auto[^"]*">Shop<\/p>/);
    expect(c).toMatch(/<nav className="flex flex-row gap-12 /);
    expect(c).toContain('role="group" aria-label="Input field"');
    expect(c).toMatch(/whitespace-nowrap">1 lb</);
    expect(c).toMatch(/<div role="separator" className="[^"]*h-\[2px\] w-\[1248px\] -mt-\[1px\] bg-\[#e6e6e6\]"/);
    expect(buildApp(figmaAppFiles(figmaToReact(page), "cart"), "preview").errors).toEqual([]);
  });

  it("uses copied images: <img> for pictures, a background for frames with content; unsafe URLs are ignored", () => {
    const ref = "a".repeat(40);
    const node: FigmaNode = {
      id: "r", name: "Hero", type: "FRAME", layoutMode: "VERTICAL", absoluteBoundingBox: bb(0, 0, 800, 400),
      fills: [{ type: "IMAGE", imageRef: "b".repeat(40), scaleMode: "FILL" }],
      children: [
        { id: "p", name: "Tomato photo", type: "RECTANGLE", fills: [{ type: "IMAGE", imageRef: ref, scaleMode: "FIT" }], absoluteBoundingBox: bb(0, 0, 160, 160) },
        text("t", "Fresh", 32),
      ],
    };
    expect(imageRefs(node).sort()).toEqual([ref, "b".repeat(40)].sort());
    const c = figmaToReact(node, { images: { [ref]: "https://cdn.codaq.test/p/1/abc.png", ["b".repeat(40)]: "https://cdn.codaq.test/p/1/hero.jpg" } }).code;
    expect(c).toContain('<img src="https://cdn.codaq.test/p/1/abc.png" alt="Tomato photo" loading="lazy" className="w-[160px] h-[160px] object-contain" />');
    expect(c).toContain('style={{ backgroundImage: "url(https://cdn.codaq.test/p/1/hero.jpg)", backgroundSize: "cover", backgroundPosition: "center" }}');
    const bad = figmaToReact(node, { images: { [ref]: 'https://x.test/a.png" onerror="alert(1)' } });
    expect(bad.code).not.toContain("onerror");
    expect(bad.code).toContain('role="img" aria-label="Tomato photo"');
    expect(buildApp(figmaAppFiles(figmaToReact(node, { images: { [ref]: "https://cdn.codaq.test/p/1/abc.png" } }), "x"), "preview").errors).toEqual([]);
  });

  it("helpers: colours, names, fonts, inference guard", () => {
    expect(figmaHex({ r: 1, g: 0, b: 0, a: 1 }, 0.5)).toBe("#ff000080");
    expect(componentName("3 – hero / v2!")).toBe("FigmaDesign3HeroV2");
    expect(componentName("")).toBe("FigmaDesign");
    expect(fontsLink(["Inter", "Bad;font"])).toBe("https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap");
    expect(inferStack({ id: "x", name: "x", type: "FRAME" }, [])).toBeNull();
  });
});
