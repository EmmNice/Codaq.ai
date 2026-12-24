import { describe, expect, it } from "vitest";
import { buildApp, previewDocument } from "../preview/build.js";
import { findNode, hashSource, injectSourceLocations, parseAvt, parseNodeId } from "./avt.js";
import { applyVisualPatches, type NodeRef } from "./patch.js";
import { VisualHistory } from "./history.js";
import { classify, isSafeUtility, readVisualProps, setVisualProps, spacingFromPx, fontSizeFromPx, radiusFromPx, splitVariant } from "./tailwind.js";
import { parseSelectionMessage } from "./selection.js";

const APP = `import { cn } from "./lib/utils";
export default function App({ items }) {
  const a = 1 < 2;
  return (
    <main className="flex flex-col gap-4 p-6 md:p-10 hover:bg-gray-50">
      <h1 className="text-3xl font-bold">Hello</h1>
      <p>
        Plain text
      </p>
      <Button variant="primary" {...rest}>Go</Button>
      <div className={cn("rounded-lg px-2", items.length > 0 && "border")} title={\`x \${a}\`}>{items.length}</div>
      <section className={styles.box} />
      <List<string> icon={<Icon className="size-4" />} />
      <>
        <span className={\`tag  text-sm\`}>Tag</span>
      </>
      <img src="/a.png" alt="" />
    </main>
  );
}
`;

const at = (src: string, needle: string) => src.indexOf(needle);
const ref = (files: Record<string, string>, file: string, start: number): NodeRef => ({ file, start, hash: hashSource(files[file]!) });

describe("AVT", () => {
  const avt = parseAvt("src/App.tsx", APP);
  const tags = avt.nodes.map((n) => n.tag);

  it("finds every element (not fragments, not comparisons) with tag names", () => {
    expect(tags).toEqual(["main", "h1", "p", "Button", "div", "section", "List", "Icon", "span", "img"]);
  });

  it("reads className sources", () => {
    const by = (t: string) => avt.nodes.find((n) => n.tag === t)!;
    expect(by("main").className).toMatchObject({ kind: "literal", value: "flex flex-col gap-4 p-6 md:p-10 hover:bg-gray-50" });
    expect(by("div").className).toMatchObject({ kind: "call-literal", value: "rounded-lg px-2", callee: "cn", others: ["border"] });
    expect(by("section").className.kind).toBe("dynamic");
    expect(by("span").className).toMatchObject({ kind: "literal", value: "tag  text-sm" });
    expect(by("Button").className.kind).toBe("none");
    expect(by("Button").hasSpread).toBe(true);
  });

  it("reads static text children only", () => {
    const by = (t: string) => avt.nodes.find((n) => n.tag === t)!;
    expect(by("h1").text?.value).toBe("Hello");
    expect(by("p").text?.value.trim()).toBe("Plain text");
    expect(by("div").text).toBeNull(); // {expression}
    expect(by("main").text).toBeNull(); // elements
    expect(by("img").text).toBeNull(); // self-closing
  });

  it("nests children; elements inside attributes belong to the enclosing parent", () => {
    const main = avt.nodes[0]!;
    const h1 = avt.nodes.find((n) => n.tag === "h1")!;
    const span = avt.nodes.find((n) => n.tag === "span")!;
    const icon = avt.nodes.find((n) => n.tag === "Icon")!;
    expect(h1.parent).toBe(main.id);
    expect(span.parent).toBe(main.id); // through the fragment
    expect(icon.parent).toBe(main.id);
    expect(main.parent).toBeNull();
    expect(main.line).toBe(5);
  });

  it("finds nodes by id and rejects bad ids", () => {
    const files = { "src/App.tsx": APP };
    const id = `src/App.tsx:${at(APP, "<h1")}`;
    expect(findNode(files, id)?.node.tag).toBe("h1");
    expect(findNode(files, "src/App.tsx:3")).toBeNull();
    expect(findNode(files, "nope")).toBeNull();
    expect(parseNodeId("src/a:b.jsx:12")).toEqual({ file: "src/a:b.jsx", start: 12 });
  });
});

describe("source locations in the preview build", () => {
  it("injects data-codaq-loc with original offsets; output still transpiles", () => {
    const out = injectSourceLocations("src/App.tsx", APP);
    expect(out).toContain(`<main data-codaq-loc="src/App.tsx:${at(APP, "<main")}" className=`);
    expect(out).not.toMatch(/<List data-codaq-loc="[^"]+"<string>/);
    expect(out).toMatch(/<List<string> icon=\{<Icon data-codaq-loc="[^"]+" className="size-4" \/>\} data-codaq-loc="[^"]+" \/>/);
    expect(out).not.toMatch(/<>\s*data-codaq/);
  });

  it("leaves unparseable files alone", () => {
    expect(injectSourceLocations("src/x.jsx", "const = <div")).toBe("const = <div");
    expect(injectSourceLocations("src/x.css", "a{}<")).toBe("a{}<");
  });

  const files = {
    "index.html": '<div id="root"></div>',
    "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);',
    "src/App.jsx": 'export default function App() { return <div className="p-4"><h1>Hi</h1></div>; }',
  };

  it("adds locations only with visualEdit on the preview target", () => {
    const plain = buildApp(files, "preview");
    const visual = buildApp(files, "preview", { visualEdit: true });
    const publish = buildApp(files, "publish", { visualEdit: true });
    expect(visual.errors).toEqual([]);
    expect(visual.modules["@app/src/App.jsx"]).toContain(`'data-codaq-loc': "src/App.jsx:`);
    expect(plain.modules["@app/src/App.jsx"]).not.toContain("data-codaq-loc");
    expect(publish.modules["@app/src/App.jsx"]).not.toContain("data-codaq-loc");
  });

  it("the preview document is unchanged unless visual editing is requested", () => {
    const build = buildApp(files, "preview");
    const doc = previewDocument(build, { reportErrors: true });
    expect(doc).not.toContain("data-codaq-overlay");
    expect(doc).not.toContain("tailwind.config");
    expect(previewDocument(build, { reportErrors: true, visualEdit: true })).toContain("data-codaq-overlay");
  });

  it("applies the shadcn theme only to projects with components.json", () => {
    const shad = buildApp({ ...files, "components.json": "{}" }, "publish");
    expect(previewDocument(shad, { reportErrors: false })).toContain("tailwind.config = {");
    expect(previewDocument(shad, { reportErrors: false })).toContain("hsl(var(--primary))");
  });
});

describe("Tailwind visual properties", () => {
  it("classifies utilities, telling text/bg colour from size, alignment and images", () => {
    expect(classify("p-4")).toBe("p");
    expect(classify("px-[13px]")).toBe("px");
    expect(classify("-mt-2")).toBe("mt");
    expect(classify("mx-auto")).toBe("mx");
    expect(classify("p-auto")).toBeNull();
    expect(classify("gap-x-2")).toBe("gapX");
    expect(classify("text-sm")).toBe("fontSize");
    expect(classify("text-center")).toBe("textAlign");
    expect(classify("text-slate-500")).toBe("textColor");
    expect(classify("text-brand")).toBe("textColor");
    expect(classify("text-ellipsis")).toBeNull();
    expect(classify("bg-[#ff0000]")).toBe("bg");
    expect(classify("bg-cover")).toBeNull();
    expect(classify("bg-gradient-to-r")).toBeNull();
    expect(classify("rounded-t-lg")).toBeNull();
    expect(classify("grid-cols-3")).toBe("gridCols");
    expect(classify("flex")).toBe("display");
    expect(classify("flex-col")).toBe("direction");
    expect(classify("flex-1")).toBeNull();
  });

  it("splits variants without breaking arbitrary values", () => {
    expect(splitVariant("md:hover:p-4")).toEqual({ variant: "md:hover", utility: "p-4" });
    expect(splitVariant("bg-[url(a:b)]")).toEqual({ variant: "", utility: "bg-[url(a:b)]" });
  });

  it("reads base and responsive values", () => {
    const c = "flex flex-col gap-4 p-6 md:p-10 hover:bg-gray-50";
    expect(readVisualProps(c)).toEqual({ display: "flex", direction: "flex-col", gap: "gap-4", p: "p-6" });
    expect(readVisualProps(c, "md")).toEqual({ p: "p-10" });
  });

  it("replaces overridden utilities and keeps everything else in place", () => {
    expect(setVisualProps("card px-2 pt-1 shadow md:p-8", { p: "p-4" })).toBe("card shadow md:p-8 p-4");
    expect(setVisualProps("p-2 card", { p: "p-6" })).toBe("p-6 card");
    expect(setVisualProps("px-2 card", { p: "p-6" })).toBe("card p-6");
    expect(setVisualProps("flex gap-2", { gap: null })).toBe("flex");
    expect(setVisualProps("p-2", { p: "p-6" }, "md")).toBe("p-2 md:p-6");
    expect(setVisualProps("", { bg: "bg-primary" })).toBe("bg-primary");
    expect(setVisualProps("a  b text-sm", { fontSize: "text-lg" })).toBe("a  b text-lg");
  });

  it("refuses unsafe or mismatched values", () => {
    expect(() => setVisualProps("", { p: "m-4" })).toThrow();
    expect(() => setVisualProps("", { bg: 'bg-red-500" onClick="x' })).toThrow();
    expect(() => setVisualProps("", { bg: "bg-[${x}]" })).toThrow();
    expect(() => setVisualProps("", { p: "p-4" }, "md:\"")).toThrow();
    expect(isSafeUtility("w-[calc(100%-2rem)]")).toBe(true);
    expect(isSafeUtility("a`b")).toBe(false);
  });

  it("converts pixels to scale tokens or arbitrary values", () => {
    expect(spacingFromPx(16)).toBe("4");
    expect(spacingFromPx(1)).toBe("px");
    expect(spacingFromPx(13)).toBe("[13px]");
    expect(fontSizeFromPx(24)).toBe("text-2xl");
    expect(fontSizeFromPx(15)).toBe("text-[15px]");
    expect(radiusFromPx(8)).toBe("rounded-lg");
    expect(radiusFromPx(4)).toBe("rounded");
    expect(radiusFromPx(10000)).toBe("rounded-full");
  });
});

describe("visual patches", () => {
  const files = { "src/App.tsx": APP, "src/other.css": "a{}" };
  const start = (needle: string) => at(APP, needle);

  it("rewrites only the className string of the target element", () => {
    const r = applyVisualPatches(files, [{ op: "style", target: ref(files, "src/App.tsx", start("<main")), set: { p: "p-8", gap: "gap-2" } }]);
    expect(r.results[0]).toMatchObject({ ok: true });
    const out = r.files["src/App.tsx"]!;
    expect(out).toContain('<main className="flex flex-col gap-2 p-8 md:p-10 hover:bg-gray-50">');
    expect(out.replace('className="flex flex-col gap-2 p-8 md:p-10 hover:bg-gray-50"', "X")).toBe(APP.replace('className="flex flex-col gap-4 p-6 md:p-10 hover:bg-gray-50"', "X"));
    expect(r.changed).toEqual(["src/App.tsx"]);
    expect(r.files["src/other.css"]).toBe("a{}");
  });

  it("edits the first literal of cn(), template literals, and inserts a missing className", () => {
    const r = applyVisualPatches(files, [
      { op: "style", target: ref(files, "src/App.tsx", start("<div className={cn")), set: { rounded: "rounded-xl" } },
      { op: "style", target: ref(files, "src/App.tsx", start("<span")), set: { fontSize: "text-base" } },
      { op: "style", target: ref(files, "src/App.tsx", start("<Button")), set: { bg: "bg-primary" } },
      { op: "style", target: ref(files, "src/App.tsx", start("<List")), set: { m: "m-2" } },
    ]);
    expect(r.results.every((x) => x.ok)).toBe(true);
    const out = r.files["src/App.tsx"]!;
    expect(out).toContain('cn("rounded-xl px-2", items.length > 0 && "border")');
    expect(out).toContain("className={`tag  text-base`}");
    expect(out).toContain('<Button className="bg-primary" variant="primary" {...rest}>Go</Button>');
    expect(out).toContain('<List<string> icon={<Icon className="size-4" />} className="m-2" />');
    // still valid code
    expect(() => parseAvt("src/App.tsx", out)).not.toThrow();
  });

  it("refuses a cn() edit that another argument would override", () => {
    const src = 'export const A = () => <a className={cn("px-2", on && "bg-red-500", `md:p-4`)}>x</a>;';
    const f = { "a.jsx": src };
    const target = ref(f, "a.jsx", src.indexOf("<a"));
    expect(applyVisualPatches(f, [{ op: "style", target, set: { bg: "bg-blue-500" } }]).results[0]).toMatchObject({ ok: false, code: "DYNAMIC_CLASSNAME" });
    expect(applyVisualPatches(f, [{ op: "style", target, set: { p: "p-2" }, variant: "md" }]).results[0]).toMatchObject({ ok: false, code: "DYNAMIC_CLASSNAME" });
    const ok = applyVisualPatches(f, [{ op: "style", target, set: { p: "p-6" } }]);
    expect(ok.files["a.jsx"]).toContain('cn("p-6", on && "bg-red-500", `md:p-4`)');
  });

  it("edits static text with escaping, keeping surrounding whitespace", () => {
    const r = applyVisualPatches(files, [
      { op: "text", target: ref(files, "src/App.tsx", start("<h1")), text: "Hi {there} <b>" },
      { op: "text", target: ref(files, "src/App.tsx", start("<p>")), text: "New text" },
    ]);
    const out = r.files["src/App.tsx"]!;
    expect(out).toContain('<h1 className="text-3xl font-bold">{"Hi {there} <b>"}</h1>');
    expect(out).toContain("<p>\n        New text\n      </p>");
  });

  it("refuses dynamic classes, non-static text, unsafe values and stale files; all-or-nothing per file", () => {
    const stale = applyVisualPatches(files, [{ op: "style", target: { file: "src/App.tsx", start: start("<main"), hash: "old" }, set: { p: "p-1" } }]);
    expect(stale.results[0]).toMatchObject({ ok: false, code: "STALE" });
    const dyn = applyVisualPatches(files, [{ op: "style", target: ref(files, "src/App.tsx", start("<section")), set: { p: "p-1" } }]);
    expect(dyn.results[0]).toMatchObject({ ok: false, code: "DYNAMIC_CLASSNAME" });
    const text = applyVisualPatches(files, [{ op: "text", target: ref(files, "src/App.tsx", start("<main")), text: "x" }]);
    expect(text.results[0]).toMatchObject({ ok: false, code: "NO_STATIC_TEXT" });
    const mixed = applyVisualPatches(files, [
      { op: "style", target: ref(files, "src/App.tsx", start("<h1")), set: { p: "p-1" } },
      { op: "classes", target: ref(files, "src/App.tsx", start("<main")), className: 'x" onClick={steal}' },
    ]);
    expect(mixed.results.map((x) => x.ok)).toEqual([false, false]);
    expect(mixed.results.some((x) => !x.ok && x.code === "UNSAFE_VALUE")).toBe(true);
    expect(mixed.files["src/App.tsx"]).toBe(APP);
    expect(mixed.changed).toEqual([]);
    const missing = applyVisualPatches(files, [{ op: "style", target: { file: "nope.jsx", start: 0, hash: "x" }, set: {} }]);
    expect(missing.results[0]).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });

  it("keeps the edited element's id so it can be re-selected after the rebuild", () => {
    const id = start("<h1");
    const r = applyVisualPatches(files, [{ op: "style", target: ref(files, "src/App.tsx", id), set: { textColor: "text-primary" } }]);
    const again = parseAvt("src/App.tsx", r.files["src/App.tsx"]!).byStart.get(id);
    expect(again?.tag).toBe("h1");
    expect(again?.className).toMatchObject({ value: "text-3xl font-bold text-primary" });
  });
});

describe("undo/redo", () => {
  it("undoes and redoes, and refuses when the file changed elsewhere", () => {
    const h = new VisualHistory(2);
    const v0 = { a: "0", b: "x" };
    const v1 = { a: "1", b: "x" };
    const v2 = { a: "2", b: "x", c: "new" };
    h.push("one", v0, v1);
    h.push("two", v1, v2);
    const u = h.undo(v2);
    expect(u).toMatchObject({ ok: true, files: v1 });
    expect(h.redo(v1)).toMatchObject({ ok: true, files: v2 });
    // someone else changed "a"
    expect(h.undo({ ...v2, a: "agent" })).toEqual({ ok: false, conflict: ["a"] });
    expect(h.undo(v2)).toMatchObject({ ok: true });
    expect(h.undo(v1)).toMatchObject({ ok: true, files: v0 });
    expect(h.undo(v0)).toEqual({ ok: false, empty: true });
    h.push("noop", v0, v0);
    expect(h.size).toBe(0);
  });

  it("drops the oldest entries past capacity and clears redo on a new edit", () => {
    const h = new VisualHistory(2);
    h.push("1", { a: "0" }, { a: "1" });
    h.push("2", { a: "1" }, { a: "2" });
    h.push("3", { a: "2" }, { a: "3" });
    expect(h.size).toBe(2);
    h.undo({ a: "3" });
    h.push("4", { a: "2" }, { a: "4" });
    expect(h.canRedo).toBe(false);
  });
});

describe("selection messages", () => {
  it("accepts only well-formed select messages", () => {
    const ok = parseSelectionMessage({ source: "codaq-preview", type: "select", payload: { loc: "src/App.jsx:12", chain: ["src/App.jsx:0", "bad loc"], tag: "div", text: "x", rect: { x: 1, y: 2, width: 3, height: 4 } } });
    expect(ok).toEqual({ loc: "src/App.jsx:12", chain: ["src/App.jsx:0"], tag: "div", text: "x", rect: { x: 1, y: 2, width: 3, height: 4 } });
    expect(parseSelectionMessage({ source: "codaq-preview", type: "select", payload: { loc: "<script>:1" } })).toBeNull();
    expect(parseSelectionMessage({ source: "other", type: "select", payload: { loc: "a:1" } })).toBeNull();
    expect(parseSelectionMessage(null)).toBeNull();
  });
});
