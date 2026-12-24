/**
 * Live check of the agent's web tools (capability webTools) on a deployed stage:
 *   1. A dependency the user names at "its current version": the agent looks it up in the registry
 *      (package_info) instead of guessing, pins the real latest major, and the app still builds.
 *   2. A docs URL the user gives: the agent reads it with fetch_url.
 *   3. A question the registry can't answer alone: web_search runs, is billed (costBreakdown
 *      websearch:*), and the summary names a source.
 *   STACK=CodaqLab npx tsx eval/web-tools-live.ts
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";
import { Harness } from "./harness.js";

const ONLY = (process.env.EVAL_ONLY ?? "1,2,3").split(",");
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
/** The saved generation item (has the cost breakdown, which the customer API doesn't return). */
async function genItem(projectId: string): Promise<Record<string, any>> {
  const out = await new CloudFormationClient({}).send(new DescribeStacksCommand({ StackName: process.env.STACK ?? "CodaqLab" }));
  const table = out.Stacks?.[0]?.Outputs?.find((o) => o.OutputKey === "TableName")?.OutputValue;
  const r = await ddb.send(new QueryCommand({ TableName: table, KeyConditionExpression: "PK = :p AND begins_with(SK, :g)", ExpressionAttributeValues: { ":p": `PROJECT#${projectId}`, ":g": "GEN#" }, ScanIndexForward: false, Limit: 1 }));
  return (r.Items?.[0] ?? {}) as Record<string, any>;
}

const STACK = process.env.STACK ?? "CodaqLab";
const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 600)}`}`);
  if (!ok) fail.push(n);
};
const APP = {
  "index.html": `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Clinic</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>`,
  "package.json": JSON.stringify({ name: "clinic", private: true, type: "module", dependencies: { react: "^18.3.1", "react-dom": "^18.3.1" } }, null, 2) + "\n",
  "src/main.jsx": `import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);\n`,
  "src/App.jsx": `export default function App() {\n  return (\n    <main style={{ maxWidth: 640, margin: "40px auto", fontFamily: "system-ui" }}>\n      <h1>Book a visit</h1>\n      <p>Pick a day for your appointment.</p>\n    </main>\n  );\n}\n`,
};

const tools = (g: Record<string, any>) => ((g.timeline ?? []) as { kind: string; tool?: string; status?: string }[]).filter((t) => t.kind === "tool").map((t) => t.tool!);

const h = new Harness(STACK);
try {
  await h.setup(15_000_000);
  const latest = (await (await fetch("https://registry.npmjs.org/react-day-picker/latest")).json()) as { version: string };
  const major = latest.version.split(".")[0];
  console.log("react-day-picker latest:", latest.version);

  // 1. Registry lookup instead of a remembered version.
  if (ONLY.includes("1")) {
    const pid = await h.createProject("Web tools 1", APP);
    const r = await h.generate(pid, "Add a date picker under the paragraph using the react-day-picker package at its current latest version (check the registry for the version and how its API works now). Show the chosen date under the calendar.", { timeoutMs: 720_000 });
    const g = ((await h.generations(pid)) as Record<string, any>[])[0] ?? {};
    const used = tools(g);
    const files = (await h.project(pid)).files;
    const pkg = JSON.parse(files["package.json"] ?? "{}") as { dependencies?: Record<string, string> };
    const pinned = pkg.dependencies?.["react-day-picker"] ?? "";
    console.log("1:", JSON.stringify({ error: r.error, mode: g.mode, intent: g.intent, used, pinned, pkg: files["package.json"], imports: Object.entries(files).filter(([, c]) => c.includes("react-day-picker")).map(([p]) => p), build: g.checks?.build?.status, msg: String(g.message ?? "").slice(0, 400) }).slice(0, 1500));
    check("1: looked the package up (package_info or fetch_url)", used.includes("package_info") || used.includes("fetch_url"), used);
    check(`1: pinned the current major (${major}.x)`, new RegExp(`^[\\^~>=]*${major}\\.`).test(pinned), pinned);
    check("1: the build passed", g.checks?.build?.status === "passed", g.checks?.build);
  }

  // 2. A URL the user gives is read.
  if (ONLY.includes("2")) {
    const pid = await h.createProject("Web tools 2", APP);
    const r = await h.generate(pid, "Read https://raw.githubusercontent.com/github/gitignore/main/Node.gitignore and add a .gitignore to this project with the sections from it that apply to a Vite React app (no others).", { timeoutMs: 600_000 });
    const g = ((await h.generations(pid)) as Record<string, any>[])[0] ?? {};
    const used = tools(g);
    const gi = (await h.project(pid)).files[".gitignore"] ?? "";
    console.log("2:", JSON.stringify({ error: r.error, mode: g.mode, intent: g.intent, used, gitignore: gi.slice(0, 300), msg: String(g.message ?? "").slice(0, 400) }).slice(0, 1200));
    check("2: read the URL with fetch_url", used.includes("fetch_url"), used);
    check("2: wrote a .gitignore from it", /node_modules/.test(gi) && /dist/.test(gi), gi.slice(0, 200));
  }

  // 3. web_search runs, is billed, and the reply names a source.
  if (ONLY.includes("3")) {
    const pid = await h.createProject("Web tools 3", APP);
    const r = await h.generate(pid, "Search the web for the current recommended way to add Tailwind CSS to a Vite project (the official setup for the latest major version), then add a short 'Setup notes' section to the README.md explaining those steps with a link to the source. Don't change the app's code.", { timeoutMs: 600_000 });
    const g = ((await h.generations(pid)) as Record<string, any>[])[0] ?? {};
    const used = tools(g);
    const breakdown = ((await genItem(pid)).costBreakdown ?? {}) as Record<string, { calls: number; chargeMicro: number; rawMicro: number }>;
    const search = Object.entries(breakdown).find(([k]) => k.startsWith("websearch:"))?.[1];
    const readme = (await h.project(pid)).files["README.md"] ?? "";
    console.log("3:", JSON.stringify({ error: r.error, mode: g.mode, intent: g.intent, used, search, charged: g.chargedMicro, readme: readme.slice(0, 400), msg: String(g.message ?? "").slice(0, 400) }).slice(0, 1500));
    check("3: ran web_search", used.includes("web_search"), used);
    check("3: search billed in the cost breakdown (raw ≥ $0.03 per search)", Boolean(search && search.rawMicro >= 30_000 * search.calls && search.chargeMicro > search.rawMicro), search);
    check("3: README cites a source URL", /https:\/\/\S+/.test(readme), readme.slice(0, 300));
    check("3: app code untouched", (await h.project(pid)).files["src/App.jsx"] === APP["src/App.jsx"]);
  }
} catch (e) {
  check("no unexpected error", false, (e as Error).stack);
} finally {
  await h.teardown().catch(() => undefined);
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
