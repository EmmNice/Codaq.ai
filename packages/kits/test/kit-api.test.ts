import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildApp, previewDocument } from "@codaq/core/preview";
import { parseAvt } from "@codaq/core/visual";
import { applyModules, catalogSummary, getModule, KIT_FILE, listModules, matchTemplate, resolveModules, templateFiles } from "../src/index";

describe("modules", () => {
  it("are versioned and declare what they need", () => {
    const ids = listModules().map((m) => m.id).sort();
    expect(ids).toEqual(["auth-otp", "mobile-web", "money", "notifications", "payments", "server-core", "ui-shadcn", "validation"]);
    for (const m of listModules()) {
      expect(m.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(m.usage.length).toBeGreaterThan(0);
    }
  });
  it("resolve dependencies first and refuse unknown ids", () => {
    const order = resolveModules(["payments"]);
    expect(order.at(-1)).toBe("payments");
    for (const dep of ["server-core", "money", "validation", "mobile-web"]) expect(order.indexOf(dep)).toBeLessThan(order.indexOf("payments"));
    expect(() => resolveModules(["stripe-magic"])).toThrow(/Unknown module/);
  });
});

describe("ui-shadcn", () => {
  it("adds shadcn/ui parts that build, get the shadcn theme, and stay editable by the visual editor", () => {
    const app = {
      "index.html": '<div id="root"></div>',
      "package.json": JSON.stringify({ dependencies: { react: "18.3.1", "react-dom": "18.3.1" } }),
      "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport "./styles/shadcn.css";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);',
      "src/App.jsx": 'import { Button } from "./components/ui/button";\nimport { Card, CardHeader, CardTitle, CardContent } from "./components/ui/card";\nexport default function App() { return <Card className="m-6"><CardHeader><CardTitle>Hi</CardTitle></CardHeader><CardContent className="flex gap-2"><Button>Go</Button><Button variant="outline">Later</Button></CardContent></Card>; }',
    };
    const r = applyModules(app, ["ui-shadcn"]);
    expect(r.conflicts).toEqual([]);
    expect(JSON.parse(r.files["package.json"]!).dependencies).toMatchObject({ clsx: "2.1.1", "tailwind-merge": "2.6.0", "class-variance-authority": "0.7.1", react: "18.3.1" });
    const build = buildApp(r.files, "preview");
    expect(build.errors).toEqual([]);
    expect(build.html.tailwindConfig).toBeDefined();
    expect(previewDocument(build, { reportErrors: false })).toContain("hsl(var(--primary))");
    const card = parseAvt("src/App.jsx", r.files["src/App.jsx"]!).nodes.find((n) => n.tag === "Card");
    expect(card?.className).toMatchObject({ kind: "literal", value: "m-6" });
  });
});

describe("applyModules", () => {
  const existing = { "package.json": JSON.stringify({ name: "shop", dependencies: { react: "18.3.1", recharts: "^2.12.0" } }), "src/App.jsx": "export default function App() { return null; }" };

  it("adds the module, its dependencies, package entries, .env.example and the kit manifest in one call", () => {
    const r = applyModules(existing, ["payments"]);
    expect(r.modules.map((m) => m.id)).toEqual(resolveModules(["payments"]));
    expect(r.files["server/payments/service.js"]).toBe(getModule("payments")!.files["server/payments/service.js"]);
    expect(r.files["server/index.js"]).toBeDefined(); // scaffold
    const pkg = JSON.parse(r.files["package.json"]!);
    expect(pkg.dependencies).toMatchObject({ react: "18.3.1", recharts: "^2.12.0", "react-router-dom": "^6.28.0" });
    expect(JSON.parse(r.files["server/package.json"]!).dependencies.pg).toBeDefined();
    expect(r.files[".env.example"]).toMatch(/^BACHS_SECRET_KEY=$/m);
    expect(r.files[".env.example"]).not.toMatch(/sk_test_[a-z0-9]{6}/i);
    const kit = JSON.parse(r.files[KIT_FILE]!);
    expect(kit.modules.payments).toBe(getModule("payments")!.version);
    expect(r.env.find((e) => e.name === "BACHS_SECRET_KEY")?.secret).toBe(true);
    expect(r.usage.find((u) => u.id === "payments")!.lines.join(" ")).toMatch(/resolveCharge/);
    expect(r.files["src/App.jsx"]).toBe(existing["src/App.jsx"]);
  });
  it("never overwrites a file the user changed (reports a conflict instead)", () => {
    const first = applyModules(existing, ["money"]).files;
    const edited = { ...first, "shared/money.js": first["shared/money.js"] + "\nexport const MINE = 1;\n" };
    const again = applyModules(edited, ["money"]);
    expect(again.conflicts).toEqual(["shared/money.js"]);
    expect(again.files["shared/money.js"]).toContain("MINE");
    expect(applyModules(edited, ["money"], { overwrite: true }).files["shared/money.js"]).not.toContain("MINE");
  });
  it("upgrading payments 1.x removes the old Paystack/Flutterwave files unless the user edited them", () => {
    const first = applyModules(existing, ["payments"]).files;
    const kit = JSON.parse(first[KIT_FILE]!);
    const oldPaystack = "// Paystack provider v1\nexport function paystack() {}\n";
    const oldFlutterwave = "// Flutterwave provider v1\nexport function flutterwave() {}\n";
    kit.modules.payments = "1.0.0";
    kit.hashes["server/payments/providers/paystack.js"] = createHash("sha256").update(oldPaystack).digest("hex").slice(0, 16);
    kit.hashes["server/payments/providers/flutterwave.js"] = createHash("sha256").update(oldFlutterwave).digest("hex").slice(0, 16);
    const project = { ...first, "server/payments/providers/paystack.js": oldPaystack, "server/payments/providers/flutterwave.js": oldFlutterwave + "// my change\n", [KIT_FILE]: JSON.stringify(kit) };
    const r = applyModules(project, ["payments"]);
    expect(r.removed).toEqual(["server/payments/providers/paystack.js"]);
    expect(r.files["server/payments/providers/paystack.js"]).toBeUndefined();
    expect(r.conflicts).toContain("server/payments/providers/flutterwave.js");
    expect(r.modules.find((m) => m.id === "payments")).toMatchObject({ version: "2.0.0", previous: "1.0.0" });
    expect(JSON.parse(r.files[KIT_FILE]!).hashes["server/payments/providers/paystack.js"]).toBeUndefined();
  });
  it("upgrades files that are still exactly an earlier module version", () => {
    const first = applyModules(existing, ["money"]).files;
    // Simulate an older shipped version: the project's recorded hash matches the file it has.
    const old = "// money v0.9\nexport const OLD = true;\n";
    const kit = JSON.parse(first[KIT_FILE]!);
    kit.hashes["shared/money.js"] = createHash("sha256").update(old).digest("hex").slice(0, 16);
    kit.modules.money = "0.9.0";
    const project = { ...first, "shared/money.js": old, [KIT_FILE]: JSON.stringify(kit) };
    const r = applyModules(project, ["money"]);
    expect(r.updated).toContain("shared/money.js");
    expect(r.conflicts).toEqual([]);
    expect(r.modules[0]).toMatchObject({ id: "money", previous: "0.9.0" });
  });
  it("is idempotent", () => {
    const once = applyModules(existing, ["auth-otp"]).files;
    const twice = applyModules(once, ["auth-otp"]);
    expect(twice.added).toEqual([]);
    expect(twice.updated).toEqual([]);
    expect(twice.files).toEqual(once);
  });
});

describe("templates", () => {
  it("fill in the app name safely", () => {
    const f = templateFiles("online-store", { appName: 'Mama Put "Deluxe" <b>' });
    expect(f["src/config.js"]).toContain('export const APP_NAME = "Mama Put Deluxe b";');
    expect(f["index.html"]).toContain("<title>Mama Put Deluxe b</title>");
    expect(() => templateFiles("nope")).toThrow(/Unknown template/);
  });
});

describe("matchTemplate", () => {
  it.each([
    ["Build me an online store to sell my fabrics with online checkout", "online-store"],
    ["I need an ecommerce site for my provisions shop", "online-store"],
    ["Booking app for my hair salon in Lekki", "service-booking"],
    ["clinic appointment system where patients pick a time slot", "service-booking"],
    ["school portal for parents to check results and pay school fees", "school-portal"],
    ["result checker and report card for my secondary school", "school-portal"],
    ["POS and inventory for my pharmacy", "pos-inventory"],
    ["point of sale app to record sales and track stock", "pos-inventory"],
    ["an ajo app for our market women", "ajo-savings"],
    ["esusu contribution group with monthly payout rotation", "ajo-savings"],
    ["chama savings group for my friends", "ajo-savings"],
    ["food delivery app for my restaurant with riders", "delivery-orders"],
    ["take orders for my buka and deliver jollof", "delivery-orders"],
  ])("%s → %s", (prompt, id) => {
    expect(matchTemplate(prompt)?.id).toBe(id);
  });
  it.each(["Hello", "build me a portfolio site", "make a snake game", "a todo list with dark mode", "landing page for my startup", "fix the login bug"])("no template for %s", (prompt) => {
    expect(matchTemplate(prompt)).toBeNull();
  });
  it("summarizes the catalog for the agent", () => {
    const s = catalogSummary();
    expect(s).toContain("payments@2.0.0");
    expect(s).toContain("ajo-savings@1.1.0");
  });
});
