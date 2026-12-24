/**
 * End-to-end check of the visual editor and Figma import in a real browser, through the same
 * pipeline the workspace uses (buildApp → previewDocument in an opaque-origin sandboxed iframe):
 *
 *  1. visual mode: clicking an element posts a select message with its source location, and the
 *     click does not reach the app;
 *  2. the location resolves to the right AVT node; a style patch and a text patch rewrite the
 *     source, and the rebuilt preview shows the new padding, colour and text;
 *  3. the parent can highlight the element after the rebuild;
 *  4. normal mode is untouched: no source attributes, and the app's own click handler runs;
 *  5. a Figma frame converted to React renders with its auto layout as flexbox.
 *
 *   npx tsx scripts/verify-visual.ts      (first run: npx playwright install chromium)
 */
import { chromium, type Page } from "playwright";
import { buildApp, previewDocument } from "@codaq/core/preview";
import { applyVisualPatches, findNode, hashSource } from "@codaq/core/visual";
import { figmaAppFiles, figmaToReact, type FigmaNode } from "@codaq/core/figma";
import { applyModules } from "@codaq/kits";

const APP: Record<string, string> = {
  "index.html": '<!doctype html><html><head><title>Fixture</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
  "package.json": JSON.stringify({ dependencies: { react: "18.3.1", "react-dom": "18.3.1" } }),
  "src/main.tsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")!).render(<App />);\n',
  "src/App.tsx": `import { useState } from "react";
const cn = (...c: (string | false)[]) => c.filter(Boolean).join(" ");
export default function App() {
  const [n, setN] = useState(0);
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-3xl font-bold">Visual fixture</h1>
      <p id="count">Clicked {n}</p>
      <button id="go" className={cn("rounded-lg px-4 py-2 text-white bg-blue-600", n > 5 && "ring-2")} onClick={() => setN(n + 1)}>Get started</button>
    </main>
  );
}
`,
};

let failures = 0;
const check = (ok: boolean, label: string, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail !== undefined ? `\n      ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failures++;
};

const browser = await chromium.launch({ args: ["--no-sandbox"] });

/** The workspace's host page: an opaque-origin iframe; messages from it are logged as JSON. */
async function host(doc: string): Promise<{ page: Page; messages: () => Promise<{ type: string; payload?: { loc: string; tag: string; chain: string[] } }[]> }> {
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><html><body style="margin:0">
    <iframe id="p" sandbox="allow-scripts allow-forms allow-modals allow-popups" style="width:1000px;height:700px;border:0"></iframe>
    <script>
      window.__msgs = [];
      addEventListener("message", (e) => {
        if (e.source !== document.getElementById("p").contentWindow || e.origin !== "null") return;
        if (e.data && e.data.source === "codaq-preview") window.__msgs.push(e.data);
      });
    </script></body></html>`);
  await page.$eval("#p", (el, d) => ((el as HTMLIFrameElement).srcdoc = d), doc);
  return { page, messages: () => page.evaluate(() => (window as unknown as { __msgs: never[] }).__msgs) };
}

const visualDoc = (files: Record<string, string>) => {
  const build = buildApp(files, "preview", { visualEdit: true });
  if (build.errors.length) throw new Error(JSON.stringify(build.errors));
  return previewDocument(build, { reportErrors: true, visualEdit: true });
};

// 1–3: select, patch, rebuild, highlight
{
  const { page, messages } = await host(visualDoc(APP));
  const frame = page.frameLocator("#p");
  await frame.getByText("Get started").waitFor({ timeout: 30_000 });
  await frame.locator("#go").click();
  await page.waitForTimeout(300);
  const select = (await messages()).find((m) => m.type === "select");
  check(Boolean(select?.payload?.loc?.startsWith("src/App.tsx:")), "click in visual mode posts the element's source location", select);
  check((await frame.locator("#count").textContent()) === "Clicked 0", "the click doesn't reach the app in visual mode");
  const found = select ? findNode(APP, select.payload!.loc) : null;
  check(found?.node.tag === "button" && found.node.className.kind === "call-literal", "the location resolves to the <button> and its cn() literal", found?.node);
  const blocked = applyVisualPatches(APP, [{ op: "style", target: { file: "src/App.tsx", start: found!.node.start, hash: found!.hash }, set: { textColor: "text-black" } }]);
  check(blocked.results[0]?.ok === true, "a cn() edit with no conflicting argument is allowed", blocked.results[0]);
  check(select?.payload?.chain[0] === findNode(APP, `src/App.tsx:${APP["src/App.tsx"]!.indexOf("<main")}`)?.node.id, "the parent chain starts at <main>", select?.payload?.chain);

  const h1 = findNode(APP, `src/App.tsx:${APP["src/App.tsx"]!.indexOf("<h1")}`)!;
  const r = applyVisualPatches(APP, [
    { op: "style", target: { file: "src/App.tsx", start: found!.node.start, hash: hashSource(APP["src/App.tsx"]!) }, set: { px: "px-8", bg: "bg-[#ff0000]" } },
    { op: "text", target: { file: "src/App.tsx", start: h1.node.start, hash: h1.hash }, text: "Edited <title> & more" },
  ]);
  check(r.results.every((x) => x.ok) && r.changed.length === 1, "style + text patches apply", r.results);
  await page.close();

  const next = await host(visualDoc(r.files));
  const f2 = next.page.frameLocator("#p");
  await f2.getByText("Edited <title> & more").waitFor({ timeout: 30_000 }).catch(() => undefined);
  const style = await f2.locator("#go").evaluate((el) => {
    const cs = getComputedStyle(el);
    return { left: cs.paddingLeft, bg: cs.backgroundColor };
  });
  check(style.left === "32px" && style.bg === "rgb(255, 0, 0)", "the rebuilt preview shows the new padding and colour", style);
  check((await f2.locator("#root h1").textContent()) === "Edited <title> & more", "the rebuilt preview shows the new (escaped) text");
  await next.page.evaluate((loc) => (document.getElementById("p") as HTMLIFrameElement).contentWindow!.postMessage({ source: "codaq-host", type: "highlight", loc }, "*"), h1.node.id);
  await next.page.waitForTimeout(200);
  const outline = await f2.locator("[data-codaq-overlay]").evaluateAll((els) => els.filter((e) => (e as HTMLElement).style.display === "block").length);
  check(outline >= 1, "the parent can highlight the edited element after the rebuild");
  await next.page.close();
}

// 4: normal mode untouched
{
  const build = buildApp(APP, "preview");
  const { page } = await host(previewDocument(build, { reportErrors: true }));
  const frame = page.frameLocator("#p");
  await frame.getByText("Get started").waitFor({ timeout: 30_000 });
  await frame.locator("#go").click();
  check((await frame.locator("#count").textContent()) === "Clicked 1", "normal preview: the app's click handler runs");
  check((await frame.locator("[data-codaq-loc]").count()) === 0, "normal preview: no source attributes in the DOM");
  await page.close();
}

// 5: Figma frame → React app renders with flex layout
{
  const solid = (r: number, g: number, b: number) => ({ type: "SOLID", color: { r, g, b, a: 1 } });
  const card: FigmaNode = {
    id: "1:1",
    name: "Pricing card",
    type: "FRAME",
    layoutMode: "VERTICAL",
    itemSpacing: 16,
    paddingTop: 24,
    paddingBottom: 24,
    paddingLeft: 24,
    paddingRight: 24,
    counterAxisAlignItems: "CENTER",
    fills: [solid(1, 1, 1)],
    cornerRadius: 12,
    absoluteBoundingBox: { x: 0, y: 0, width: 360, height: 300 },
    children: [
      { id: "1:2", name: "Title", type: "TEXT", characters: "Pro plan", style: { fontSize: 32, fontWeight: 700 }, fills: [solid(0, 0, 0)] },
      {
        id: "1:3",
        name: "Button",
        type: "FRAME",
        layoutMode: "HORIZONTAL",
        paddingLeft: 20,
        paddingRight: 20,
        paddingTop: 10,
        paddingBottom: 10,
        primaryAxisAlignItems: "CENTER",
        counterAxisAlignItems: "CENTER",
        fills: [solid(0.39, 0.4, 0.95)],
        children: [{ id: "1:4", name: "Label", type: "TEXT", characters: "Get started", style: { fontSize: 16 }, fills: [solid(1, 1, 1)] }],
      },
    ],
  };
  const conv = figmaToReact(card);
  const files = figmaAppFiles(conv, "Pricing");
  const build = buildApp(files, "preview");
  check(build.errors.length === 0, "the imported Figma app builds", build.errors);
  const { page, messages } = await host(previewDocument(build, { reportErrors: true }));
  const frame = page.frameLocator("#p");
  const shown = await frame.getByText("Pro plan").waitFor({ timeout: 30_000 }).then(() => true).catch(() => false);
  check(shown, "the imported design renders its text");
  const layout = await frame.locator("button").evaluate((el) => {
    const cs = getComputedStyle(el);
    const parent = getComputedStyle(el.parentElement!);
    return { display: cs.display, justify: cs.justifyContent, padL: cs.paddingLeft, parentDir: parent.flexDirection, parentGap: parent.rowGap };
  });
  check(layout.display === "flex" && layout.justify === "center" && layout.padL === "20px" && layout.parentDir === "column" && layout.parentGap === "16px", "auto layout became flexbox (direction, gap, padding, alignment)", layout);
  const errs = (await messages()).filter((m) => m.type === "error" || m.type === "blank");
  check(errs.length === 0, "no runtime errors in the imported app", errs);
  await page.close();
}

// 6: shadcn/ui kit module renders with its theme, and its usage sites are visually editable
{
  const base = {
    "index.html": '<div id="root"></div>',
    "package.json": JSON.stringify({ dependencies: { react: "18.3.1", "react-dom": "18.3.1" } }),
    "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport "./styles/shadcn.css";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);',
    "src/App.jsx": 'import { Button } from "./components/ui/button";\nexport default function App() { return <div className="flex gap-2 p-6"><Button id="primary">Save</Button><Button id="outline" variant="outline">Cancel</Button></div>; }',
  };
  const files = applyModules(base, ["ui-shadcn"]).files;
  const { page, messages } = await host(visualDoc(files));
  const frame = page.frameLocator("#p");
  await frame.getByText("Save").waitFor({ timeout: 30_000 });
  const bg = await frame.locator("#primary").evaluate((el) => getComputedStyle(el).backgroundColor);
  check(bg === "rgb(15, 23, 42)", "shadcn/ui Button uses the theme's --primary colour", bg);
  await frame.locator("#outline").click();
  await page.waitForTimeout(300);
  const sel = (await messages()).find((m) => m.type === "select");
  check(Boolean(sel?.payload?.loc.startsWith("src/App.jsx:")), "clicking a shadcn Button selects its usage in App.jsx (props spread passes the location)", sel?.payload?.loc);
  await page.close();
}

await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : "\nVisual editor and Figma import verified in Chromium");
process.exit(failures ? 1 : 0);
