/**
 * Live check of the aws_docs tool (capability awsDocs) on a deployed stage:
 *   1. An app that uses the AWS SDK: the agent checks the AWS docs (aws_docs) before writing
 *      AWS code, and the app still builds.
 *   2. An app that doesn't use AWS: aws_docs is never used, and the reply doesn't mention AWS.
 *   STACK=CodaqLab npx tsx eval/aws-docs-live.ts
 */
import { Harness } from "./harness.js";

const ONLY = (process.env.EVAL_ONLY ?? "1,2").split(",");
const STACK = process.env.STACK ?? "CodaqLab";
const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 600)}`}`);
  if (!ok) fail.push(n);
};
const app = (deps: Record<string, string>) => ({
  "index.html": `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Gallery</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>`,
  "package.json": JSON.stringify({ name: "gallery", private: true, type: "module", dependencies: { react: "^18.3.1", "react-dom": "^18.3.1", ...deps } }, null, 2) + "\n",
  "src/main.jsx": `import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);\n`,
  "src/App.jsx": `export default function App() {\n  return (\n    <main style={{ maxWidth: 640, margin: "40px auto", fontFamily: "system-ui" }}>\n      <h1>Photo gallery</h1>\n      <p>Share your photos.</p>\n    </main>\n  );\n}\n`,
});
const tools = (g: Record<string, any>) => ((g.timeline ?? []) as { kind: string; tool?: string }[]).filter((t) => t.kind === "tool").map((t) => t.tool!);

const h = new Harness(STACK);
try {
  await h.setup(15_000_000);

  // 1. The user's own AWS: the agent checks the docs.
  if (ONLY.includes("1")) {
    const pid = await h.createProject("AWS docs 1", app({ "@aws-sdk/client-s3": "^3.700.0", "@aws-sdk/s3-request-presigner": "^3.700.0" }));
    const r = await h.generate(
      pid,
      "My photos go to my own S3 bucket. Add src/upload.js with a function that creates a presigned PUT URL with the AWS SDK v3 (bucket and region from VITE_ env vars), and an upload button in App.jsx that uploads the chosen file to that URL. Check the official AWS docs for the right presigner API and the CORS setting my bucket needs, and put the CORS JSON in the README.",
      { timeoutMs: 720_000 },
    );
    const g = ((await h.generations(pid)) as Record<string, any>[])[0] ?? {};
    const used = tools(g);
    const files = (await h.project(pid)).files;
    console.log("1:", JSON.stringify({ error: r.error, intent: g.intent, used, upload: (files["src/upload.js"] ?? "").slice(0, 400), readme: (files["README.md"] ?? "").slice(0, 300), build: g.checks?.build?.status }).slice(0, 1600));
    check("1: checked the AWS docs (aws_docs)", used.includes("aws_docs"), used);
    check("1: used the v3 presigner", /getSignedUrl/.test(files["src/upload.js"] ?? "") && /@aws-sdk\/s3-request-presigner/.test(files["src/upload.js"] ?? ""), (files["src/upload.js"] ?? "").slice(0, 200));
    check("1: README has the bucket CORS rules", /AllowedMethods/i.test(files["README.md"] ?? ""), (files["README.md"] ?? "").slice(0, 200));
    check("1: the build passed", g.checks?.build?.status === "passed", g.checks?.build);
  }

  // 2. No AWS: the tool stays out of the way.
  if (ONLY.includes("2")) {
    const pid = await h.createProject("AWS docs 2", app({}));
    const r = await h.generate(pid, "Add a grid of six placeholder photo cards under the paragraph, with a caption on each.", { timeoutMs: 600_000 });
    const g = ((await h.generations(pid)) as Record<string, any>[])[0] ?? {};
    const used = tools(g);
    const msg = String(g.message ?? "");
    console.log("2:", JSON.stringify({ error: r.error, used, msg: msg.slice(0, 300) }).slice(0, 800));
    check("2: aws_docs not used", !used.includes("aws_docs"), used);
    check("2: reply doesn't mention AWS", !/\b(aws|amazon web services)\b/i.test(msg), msg.slice(0, 200));
  }
} catch (e) {
  check("no unexpected error", false, (e as Error).stack);
} finally {
  await h.teardown().catch(() => undefined);
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
