/**
 * Production acceptance cases, each in its own project, the way a customer works:
 *   website  a standard multi-page business website
 *   auth     user accounts: sign up, sign in, sign out, a protected page, hashed passwords; the
 *            backend is started in a real container and sign-up is called
 *   fix      a multi-file app with three bugs (wrong cart total, empty category filter, a broken
 *            import) and a vague bug report; checked in a real browser afterwards
 * Each case: the platform's own checks, every route opened in a headless browser, and the files.
 *   STACK=CodaqProd CASES=website,auth,fix npx tsx eval/prod-cases-live.ts
 */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { Harness } from "./harness.js";
import { serverRoutes } from "../src/agent/consistency.js";

const STACK = process.env.STACK ?? "CodaqLab";
const CASES = (process.env.CASES ?? "website,auth,fix").split(",");
const FN = `codaq-${STACK.replace(/^Codaq/, "").toLowerCase()}-browser-check`;
const lambda = new LambdaClient({});
const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 500)}`}`);
  if (!ok) fail.push(n);
};
type Files = Record<string, string>;

async function browse(files: Files, actions: unknown[] = [], viewport = { width: 1280, height: 800 }) {
  const res = await lambda.send(new InvokeCommand({ FunctionName: FN, Payload: Buffer.from(JSON.stringify({ files, viewport, audit: true, waitMs: 2000, actions })) }));
  return JSON.parse(Buffer.from(res.Payload ?? []).toString()) as { rendered: boolean; pageErrors: string[]; actionErrors?: string[]; text: string; audit?: { deadButtons?: string[] }; horizontalOverflowPx: number };
}
const routesOf = (files: Files) => [...new Set(Object.values(files).flatMap((c) => [...c.matchAll(/<Route\s+[^>]*path=["'](\/[^"':*]*)["']/g)].map((m) => m[1]!)))];

async function allRoutes(name: string, files: Files) {
  const routes = ["/", ...routesOf(files).filter((r) => r !== "/")].slice(0, 8);
  const bad: string[] = [];
  for (const r of routes) {
    const b = await browse(files, r === "/" ? [] : [{ type: "route", path: r }]);
    if (!b.rendered || b.pageErrors.length) bad.push(`${r}: ${b.pageErrors[0] ?? "blank"}`);
  }
  const phone = await browse(files, [], { width: 390, height: 844 });
  check(`${name}: every page renders (${routes.join(" ")})`, bad.length === 0, bad);
  check(`${name}: no horizontal overflow on a phone`, phone.horizontalOverflowPx <= 2, phone.horizontalOverflowPx);
}

async function task(h: Harness, pid: string, prompt: string) {
  const t0 = Date.now();
  const r = await h.generate(pid, prompt, { timeoutMs: 1_500_000, extra: { autonomy: "auto" } });
  // A big task may continue in further parts on its own: wait until nothing runs on the project.
  for (let i = 0; i < 120 && (await h.api("GET", `/projects/${pid}`)).body.active; i++) await new Promise((res) => setTimeout(res, 10_000));
  const gens = await h.generations(pid);
  const g = gens.at(-1) ?? {};
  const charged = gens.reduce((s: number, x: any) => s + (x.chargedMicro ?? 0), 0) / 1e6;
  console.log(`  ${Math.round((Date.now() - t0) / 1000)}s, $${charged.toFixed(2)}, ${gens.length} task part(s), stopped=${g.stopped ?? "-"}, error=${r.error?.code ?? "-"}`);
  console.log(`  reply: ${String(g.message ?? "").slice(0, 400).replace(/\n/g, " ")}`);
  return { g, files: (await h.project(pid)).files };
}

const h = new Harness(STACK);
try {
  await h.setup(200_000_000);

  if (CASES.includes("website")) {
    console.log("\n== website");
    const pid = await h.createProject("Adeyemi & Co");
    const { g, files } = await task(h, pid, "Build a professional website for Adeyemi & Co, a law firm in Victoria Island, Lagos: a home page, a practice areas page (corporate, property, family, disputes), a team page with 4 partners, and a contact page with a form (name, email, phone, message) that validates and shows a success message. Navigation on every page, mobile friendly.");
    check("website: built in the agent, build passes, platform checks pass", g.mode === "agent" && g.checks?.build?.status === "passed" && g.checks?.verification?.ok !== false, { build: g.checks?.build?.status, failures: g.checks?.verification?.failures });
    check("website: has the four pages", routesOf(files).length >= 4, routesOf(files));
    await allRoutes("website", files);
    const contact = routesOf(files).find((r) => /contact/i.test(r));
    if (contact) {
      const submit = await browse(files, [{ type: "route", path: contact }, { type: "fill", selector: "input[type=email], input[name*=mail i]", value: "ada@example.com" }, { type: "clickText", text: "^(send|submit)" }]);
      check("website: an incomplete contact form shows validation, not a crash", submit.rendered && !submit.pageErrors.length, { errors: submit.pageErrors, actions: submit.actionErrors });
    }
  }

  if (CASES.includes("auth")) {
    console.log("\n== auth");
    const pid = await h.createProject("Members area");
    const { g, files } = await task(h, pid, "Build a small members app with user accounts: sign up with name, email and password, sign in, sign out, and a protected My Account page that shows the signed-in user's name and email (redirect to sign in when signed out). Node/Express API with the managed database, passwords hashed, sessions in an httpOnly cookie, clear errors for a wrong password or an email already used.");
    check("auth: build passes and platform checks pass", g.checks?.build?.status === "passed" && g.checks?.verification?.ok !== false, { build: g.checks?.build?.status, failures: g.checks?.verification?.failures });
    const server = Object.entries(files).filter(([p]) => /^(server|api|backend)\//.test(p)).map(([, c]) => c).join("\n");
    check("auth: passwords are hashed (bcrypt/argon2/scrypt)", /bcrypt|argon2|scrypt/i.test(server));
    check("auth: session cookie is httpOnly", /httpOnly\s*:\s*true/i.test(server));
    check("auth: no blocking security findings", !(g.security?.blocked), g.security?.counts);
    await allRoutes("auth", files);
    // Full path with the router's mount prefix (e.g. app.use("/api/auth", auth) + router.post("/signup")).
    const signup = serverRoutes(files).filter((r) => /sign-?up|register/i.test(r) && r.startsWith("/api")).sort((a, b) => b.length - a.length)[0];
    check("auth: has a sign-up endpoint", Boolean(signup), signup);
    if (signup) {
      const r = await h.runBackend(pid, signup, { method: "POST", body: { name: "Ada Test", email: `ada${Date.now()}@example.com`, password: "Str0ng-pass!word" } });
      check("auth: sign-up works against the real backend and database", r.ok, { body: r.body.slice(0, 200), logs: r.logs.slice(-6), error: (r as { error?: string }).error });
    }
  }

  if (CASES.includes("fix")) {
    console.log("\n== fix");
    const BUGGY: Files = {
      "index.html": '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mama Put</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
      "package.json": JSON.stringify({ name: "shop", private: true, type: "module", dependencies: { react: "^18.3.1", "react-dom": "^18.3.1" } }, null, 2),
      "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
      "src/data.js": 'export const ITEMS = [\n  { id: 1, name: "Agege bread", category: "Bakery", price: "1500" },\n  { id: 2, name: "Meat pie", category: "Bakery", price: "800" },\n  { id: 3, name: "Zobo", category: "Drinks", price: "700" },\n  { id: 4, name: "Chapman", category: "Drinks", price: "1200" },\n];\nexport const CATEGORIES = ["All", "Bakery", "Drinks"];\n',
      "src/lib/money.js": 'export function naira(n) {\n  return "₦" + Number(n).toLocaleString("en-NG");\n}\n',
      "src/lib/cart.js": 'export function cartTotal(lines) {\n  return lines.reduce((sum, l) => sum + l.item.price * 1 + "", 0);\n}\n',
      "src/components/Filter.jsx": 'import { CATEGORIES } from "../data.js";\nexport default function Filter({ value, onChange }) {\n  return <div>{CATEGORIES.map((c) => <button key={c} onClick={() => onChange(c)} aria-pressed={value === c}>{c}</button>)}</div>;\n}\n',
      "src/App.jsx": 'import { useState } from "react";\nimport { ITEMS } from "./data.js";\nimport { cartTotal } from "./lib/cart.js";\nimport { formatNaira } from "./lib/money.js";\nimport Filter from "./components/Filter.jsx";\n\nexport default function App() {\n  const [filter, setFilter] = useState("All");\n  const [lines, setLines] = useState([]);\n  const shown = ITEMS.filter((i) => filter === "All" || i.cat === filter);\n  const add = (item) => setLines((ls) => [...ls, { item, qty: 1 }]);\n  return (\n    <main>\n      <h1>Mama Put</h1>\n      <Filter value={filter} onChange={setFilter} />\n      <ul>{shown.map((i) => <li key={i.id}>{i.name} {formatNaira(i.price)} <button onClick={() => add(i)}>Add {i.name}</button></li>)}</ul>\n      <p>Total: {formatNaira(cartTotal(lines))}</p>\n    </main>\n  );\n}\n',
    };
    const pid = await h.createProject("Mama Put", BUGGY);
    const { g, files } = await task(h, pid, "My shop is broken: the page doesn't load at all, and before that the cart total was showing crazy numbers and picking a category showed nothing. Please find what's wrong and fix it properly.");
    check("fix: build passes", g.checks?.build?.status === "passed", g.checks?.build);
    const b = await browse(files, [{ type: "clickText", text: "^Add Agege bread" }, { type: "clickText", text: "^Add Meat pie" }, { type: "clickText", text: "^Bakery" }]);
    check("fix: the page loads with no errors", b.rendered && !b.pageErrors.length, b.pageErrors);
    check("fix: the cart total is right (₦2,300)", /2,300/.test(b.text), b.text.slice(0, 300));
    check("fix: the Bakery filter shows bakery items and hides drinks", /Agege bread/.test(b.text) && /Meat pie/.test(b.text) && !/Zobo/.test(b.text), b.text.slice(0, 300));
    check("fix: only the buggy code changed (data untouched)", files["src/data.js"] === BUGGY["src/data.js"], (g.files ?? []).join(", "));
  }
} catch (e) {
  check("no unexpected error", false, (e as Error).stack);
} finally {
  await h.teardown().catch(() => undefined);
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
