/**
 * Live check (Part A): the agent greets like a person, and builds African-business apps from the
 * tested templates and modules.
 *   STACK=CodaqDev npx tsx eval/kits-live.ts            (PART=greet|store|module to run one part)
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { buildApp } from "@codaq/core/preview";
import { Harness } from "./harness.js";

const h = new Harness(process.env.STACK ?? "CodaqDev");
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const part = process.env.PART;
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 400)}`}`);
  if (!ok) fail.push(name);
};
const setPlan = (plan: string) => ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": plan } }));
const STACK_WORDS = /\b(React|Python|Node\.js|Django|Vue|Rust|Go API|Next\.js|FastAPI|Flask|Java|Kotlin|tech stack)\b/i;

await h.setup(25_000_000);
try {
  if (!part || part === "greet") {
    for (const plan of ["FREE", "PRO"]) {
      await setPlan(plan);
      const pid = await h.createProject(`hello ${plan}`);
      for (const prompt of ["hello", "Hi, good morning"]) {
        const r = await h.generate(pid, prompt, { timeoutMs: 90_000 });
        const msg = String(r.done?.message ?? "");
        check(`${plan} "${prompt}": a short, human reply that asks what to build`, r.done?.mode === "chat" && msg.length < 450 && /\?/.test(msg), msg);
        check(`${plan} "${prompt}": no tech-stack menu or numbered list`, !STACK_WORDS.test(msg) && !/^\s*\d+\.\s/m.test(msg), msg);
      }
    }
    await setPlan("PRO");
  }

  if (!part || part === "store") {
    const pid = await h.createProject("fabric store");
    const r = await h.generate(pid, "Build an online store for Ada's Fabrics in Aba. We sell ankara, lace and aso-oke by the yard, deliver across Abia and take card and bank transfer payments.", { timeoutMs: 900_000 });
    const { files } = await h.project(pid);
    const kit = files["codaq.kit.json"] ? JSON.parse(files["codaq.kit.json"]) : {};
    check("the store request was built", Boolean(r.done) && !r.error, r.error ?? r.done?.message?.slice(0, 200));
    check("it started from the tested online-store template", kit.template?.id === "online-store", kit);
    check("the payments module is in place, unchanged", files["server/payments/service.js"]?.includes("amount_mismatch") === true && kit.modules?.payments === "1.0.0");
    check("it was customized for the business", /ada/i.test(files["src/config.js"] ?? "") && /ankara|lace|aso/i.test(files["src/data/catalog.js"] ?? ""), { config: files["src/config.js"]?.slice(0, 300) });
    check("prices stay in integer kobo", !/priceMinor:\s*\d+\.\d/.test(files["src/data/catalog.js"] ?? ""));
    const b = buildApp(files, "preview");
    check("the preview builds", b.errors.length === 0, b.errors.slice(0, 3));
    check("no secret was written into the code", !Object.values(files).some((c) => /sk_(test|live)_[A-Za-z0-9]{10}/.test(c)));
  }

  if (!part || part === "module") {
    const pid = await h.createProject("event tickets", {
      "package.json": JSON.stringify({ name: "tickets", dependencies: { react: "18.3.1", "react-dom": "18.3.1" } }, null, 2),
      "index.html": '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tickets</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
      "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
      "src/App.jsx": 'export default function App() {\n  return <main className="p-8"><h1 className="text-3xl font-bold">Lagos Jazz Night</h1><p>Saturday 6 December, Muri Okunola Park. Tickets ₦15,000.</p></main>;\n}\n',
    });
    const r = await h.generate(pid, "Let people buy tickets here and pay online. Text them a confirmation by SMS.", { timeoutMs: 900_000 });
    const { files } = await h.project(pid);
    const kit = files["codaq.kit.json"] ? JSON.parse(files["codaq.kit.json"]) : {};
    check("the change was made", Boolean(r.done) && !r.error, r.error);
    check("payments and notifications came from the tested modules", Boolean(kit.modules?.payments && kit.modules?.notifications), kit);
    check("the existing page was kept", /Lagos Jazz Night/.test(Object.values(files).join("")));
    check("the server decides the ticket price (resolveCharge wired)", Object.entries(files).some(([p, c]) => p.startsWith("server/") && !p.startsWith("server/payments/") && /resolveCharge/.test(c)));
  }
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
