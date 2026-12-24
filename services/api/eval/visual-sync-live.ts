/**
 * Live check of the visual sync engine on a deployed stage (CodaqLab: the capabilities are lab-only).
 *   STACK=CodaqLab npx tsx eval/visual-sync-live.ts
 *   PART=api|figma|heal to run one part. FIGMA_TOKEN + FIGMA_URL (a frame link) run the real import.
 *
 *  api:   GET /me exposes the capabilities; a visual patch saves through PUT /files with baseVersion,
 *         a stale baseVersion gets 409; Figma is offered on Integrations; a bad token is rejected by
 *         Figma itself (proves the Lambda reaches api.figma.com); import needs a connected token.
 *  figma: with FIGMA_TOKEN/FIGMA_URL: connect, import as a new app (builds) and into an existing project.
 *  heal:  one real build; the agent's checks include the visual defect check (costs ≈ $0.5–3 test credit).
 */
import { buildApp } from "@codaq/core/preview";
import { applyVisualPatches, findNode, parseAvt } from "@codaq/core/visual";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { Harness } from "./harness.js";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const h = new Harness(process.env.STACK ?? "CodaqLab");
const part = process.env.PART;
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 500)}`}`);
  if (!ok) fail.push(name);
};

const APP = {
  "index.html": '<div id="root"></div>',
  "package.json": '{"dependencies":{"react":"18.3.1","react-dom":"18.3.1"}}',
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
  "src/App.jsx": 'export default function App() {\n  return (\n    <main className="flex flex-col gap-4 p-6">\n      <h1 className="text-3xl font-bold">Hello lab</h1>\n    </main>\n  );\n}\n',
};

await h.setup(20_000_000);
try {
  if (!part || part === "api") {
    const me = await h.api("GET", "/me");
    check("GET /me exposes visualEditor and figmaImport", me.body.capabilities?.visualEditor === true && me.body.capabilities?.figmaImport === true, me.body.capabilities);

    const pid = await h.createProject("visual sync live", APP);
    const p = await h.project(pid);
    const h1 = parseAvt("src/App.jsx", p.files["src/App.jsx"]!).nodes.find((n) => n.tag === "h1")!;
    const found = findNode(p.files, h1.id)!;
    const r = applyVisualPatches(p.files, [{ op: "style", target: { file: "src/App.jsx", start: h1.start, hash: found.hash }, set: { p: "p-8", textColor: "text-indigo-600" } }]);
    check("visual patch applies to the stored source", r.results[0]?.ok === true);
    const saved = await h.api("PUT", `/projects/${pid}/files`, { files: r.files, baseVersion: p.version });
    check("PUT /files with baseVersion saves the patched source", saved.status === 200 && saved.body.version === p.version + 1, saved);
    const after = await h.project(pid);
    check("the stored file is exactly the patched one", after.files["src/App.jsx"] === r.files["src/App.jsx"]);
    const stale = await h.api("PUT", `/projects/${pid}/files`, { files: p.files, baseVersion: p.version });
    check("a stale baseVersion is refused with 409 (nothing overwritten)", stale.status === 409 && stale.body.error === "VERSION_CONFLICT", stale);
    check("the newer version survived the stale save", (await h.project(pid)).files["src/App.jsx"] === r.files["src/App.jsx"]);

    const integ = await h.api("GET", "/integrations");
    check("Integrations offers Figma", (integ.body.available ?? []).some((a: { id: string }) => a.id === "figma"), integ.body.available);
    const bad = await h.api("PUT", "/integrations/figma", { token: "figd_not_a_real_token_0123456789" });
    check("a bad Figma token is rejected by Figma (the API reaches api.figma.com)", bad.status === 400 && bad.body.error === "FIGMA_TOKEN_REJECTED", bad);
    const badUrl = await h.api("POST", "/import/figma", { url: "https://evil.example.com/design/AbCdEf1234567890/x" });
    check("import refuses non-Figma URLs", badUrl.status === 400 && badUrl.body.error === "INVALID_FIGMA_URL", badUrl);
    if (!process.env.FIGMA_TOKEN) {
      const noTok = await h.api("POST", "/import/figma", { url: "https://www.figma.com/design/AbCdEf1234567890/x?node-id=1-2" });
      check("import without a connected token explains how to connect", noTok.status === 400 && noTok.body.error === "FIGMA_NOT_CONNECTED", noTok);
    }
  }

  if ((!part || part === "figma") && process.env.FIGMA_TOKEN && process.env.FIGMA_URL) {
    const c = await h.api("PUT", "/integrations/figma", { token: process.env.FIGMA_TOKEN });
    check("Figma token connects", c.status === 200 && Boolean(c.body.account), { status: c.status, account: c.body.account, error: c.body.error });
    const listed = await h.api("GET", "/integrations");
    check("the token is never returned", !JSON.stringify(listed.body).includes(process.env.FIGMA_TOKEN));
    const r = await h.api("POST", "/import/figma", { url: process.env.FIGMA_URL });
    check("import as a new app", r.status === 201 && r.body.mode === "new", { status: r.status, error: r.body.error, message: r.body.message, stats: r.body.stats, warnings: r.body.warnings });
    if (r.status === 201) {
      const p = await h.project(r.body.project.projectId);
      const build = buildApp(p.files, "preview");
      check("the imported app builds", build.errors.length === 0, build.errors);
      console.log("      component:", r.body.path, "\n" + (p.files[r.body.path] ?? "").split("\n").slice(0, 25).join("\n"));
      const pid = await h.createProject("figma into existing", APP);
      const v = (await h.project(pid)).version;
      const into = await h.api("POST", "/import/figma", { url: process.env.FIGMA_URL, projectId: pid, baseVersion: v });
      const after = await h.project(pid);
      check("import into an existing project adds one component file and keeps the rest", into.status === 200 && into.body.mode === "component" && after.files["src/App.jsx"] === APP["src/App.jsx"] && Boolean(after.files[into.body.path]), { status: into.status, mode: into.body.mode, path: into.body.path });
    }
    await h.api("DELETE", "/integrations/figma");
  } else if (part === "figma") console.log("SKIP  figma: set FIGMA_TOKEN and FIGMA_URL");

  if (!part || part === "heal") {
    const pid = await h.createProject("visual heal live");
    const r = await h.generate(pid, "Build a pricing page for Lumen Analytics with three plan cards side by side (Starter $9, Professional $29, Enterprise $99), each with a short feature list and a 'Start free trial' button.", { timeoutMs: 900_000 });
    check("the build finishes", Boolean(r.done), r.error);
    const vh = r.done?.checks?.visualHeal;
    check("the agent ran the visual defect check", Boolean(vh && vh.detections >= 1), r.done?.checks ? Object.keys(r.done.checks) : null);
    console.log("      visualHeal:", JSON.stringify(vh), "| build:", JSON.stringify(r.done?.checks?.build ?? null), "| charged µ$:", r.done?.chargedMicro ?? r.done?.charges);
    const gen = (await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :g)", ExpressionAttributeValues: { ":pk": `PROJECT#${pid}`, ":g": "GEN#" }, ScanIndexForward: false, Limit: 1 }))).Items?.[0];
    check("the generation record has the visual check and its cost line", Boolean(gen?.visualHeal) && Object.keys(gen?.costBreakdown ?? {}).some((k: string) => k.startsWith("visual-check:")), { visualHeal: gen?.visualHeal, cost: Object.keys(gen?.costBreakdown ?? {}) });
    const p = await h.project(pid);
    check("the saved app builds", buildApp(p.files, "preview").errors.length === 0);
  }
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} failed: ${fail.join("; ")}` : "\nAll visual sync live checks passed");
process.exit(fail.length ? 1 : 0);
