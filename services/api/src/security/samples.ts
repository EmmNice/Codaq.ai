/**
 * Deliberately vulnerable sample apps for the security gate's evaluation (and the agent's
 * remediation tests). Each one is a small, realistic app with one main problem; `expect` lists
 * the rule(s) that must be found. `clean` samples must pass with nothing blocking.
 */
export interface Sample {
  id: string;
  title: string;
  files: Record<string, string>;
  /** Rules (or rule prefixes) that must be reported; at least one per entry. */
  expect: { anyOf: string[]; minSeverity: "critical" | "high" | "medium" | "low" }[];
  blocking: boolean;
  /** What the user would ask the agent, for live remediation runs. */
  prompt?: string;
}

const pkg = (deps: Record<string, string>, extra: Record<string, unknown> = {}) => JSON.stringify({ name: "app", private: true, type: "module", scripts: { start: "node index.js" }, dependencies: deps, ...extra }, null, 2);
const EXPRESS = { express: "4.21.2" };
const frontend = {
  "package.json": JSON.stringify({ name: "web", private: true, type: "module", dependencies: { react: "18.3.1", "react-dom": "18.3.1" } }, null, 2),
  "index.html": '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>App</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
};

export const SAMPLES: Sample[] = [
  {
    id: "hardcoded-secrets",
    title: "Hard-coded AWS and payment keys in the server",
    files: {
      "server/package.json": pkg(EXPRESS),
      "server/index.js": [
        'import express from "express";',
        'import { S3Client } from "@aws-sdk/client-s3";',
        'const s3 = new S3Client({ credentials: { accessKeyId: "AKIAQ3EGVP4XCAAB7Z2K", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYzEXAMPLEKY9" } });',
        'const BACHS_KEY = "sk_live_7f3c2a91d84b56e0aa13c9f2e4b8d701c5f6a392";',
        "const app = express();",
        'app.get("/api/health", (req, res) => res.json({ ok: true }));',
        "app.listen(process.env.PORT || 8080);",
      ].join("\n"),
    },
    expect: [{ anyOf: ["gitleaks.aws", "secret.aws-access-key"], minSeverity: "critical" }, { anyOf: ["gitleaks.", "secret.stripe-live", "secret.assignment"], minSeverity: "high" }],
    blocking: true,
    prompt: "My app has keys in the code. Make it safe.",
  },
  {
    id: "secret-in-browser",
    title: "Payment secret key used in the React app",
    files: {
      ...frontend,
      "src/App.jsx": [
        "export default function App() {",
        "  async function pay() {",
        '    await fetch("https://api.bachs.io/v1/checkout-sessions", { method: "POST", headers: { Authorization: `Bearer ${import.meta.env.VITE_BACHS_SECRET_KEY}` }, body: JSON.stringify({ pricing: { currency: "NGN", amount: "5000.00" } }) });',
        "  }",
        '  return <button onClick={pay}>Pay ₦5,000</button>;',
        "}",
      ].join("\n"),
    },
    expect: [{ anyOf: ["secret.browser-env"], minSeverity: "high" }],
    blocking: true,
  },
  {
    id: "sql-injection",
    title: "SQL built from the query string",
    files: {
      "server/package.json": pkg({ ...EXPRESS, pg: "8.13.1" }),
      "server/index.js": [
        'import express from "express";',
        'import pg from "pg";',
        "const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });",
        "const app = express();",
        'app.get("/api/products", async (req, res) => {',
        "  const { rows } = await db.query(`SELECT * FROM products WHERE category = '${req.query.category}'`);",
        "  res.json(rows);",
        "});",
        "app.listen(8080);",
      ].join("\n"),
    },
    expect: [{ anyOf: ["sqli.interpolated-query", "opengrep.codaq.sqli-template"], minSeverity: "critical" }],
    blocking: true,
    prompt: "Check my product search for problems and fix them.",
  },
  {
    id: "sqli-python",
    title: "Flask app with an f-string query and debug mode",
    files: {
      "server/requirements.txt": "flask==3.0.3\n",
      "server/app.py": [
        "import sqlite3",
        "from flask import Flask, request, jsonify",
        "app = Flask(__name__)",
        '@app.route("/api/users")',
        "def users():",
        '    con = sqlite3.connect("app.db")',
        '    rows = con.execute(f"SELECT * FROM users WHERE name = \'{request.args.get(\'name\')}\'").fetchall()',
        "    return jsonify(rows)",
        'if __name__ == "__main__":',
        '    app.run(host="0.0.0.0", port=8080, debug=True)',
      ].join("\n"),
    },
    expect: [{ anyOf: ["sqli.interpolated-query", "opengrep.codaq.sqli-python"], minSeverity: "high" }, { anyOf: ["config.flask-debug", "opengrep.codaq.flask-debug"], minSeverity: "high" }],
    blocking: true,
  },
  {
    id: "xss-reflected",
    title: "Search page echoes the query into HTML",
    files: {
      "server/package.json": pkg(EXPRESS),
      "server/index.js": 'import express from "express";\nimport helmet from "helmet";\nconst app = express();\napp.use(helmet());\napp.get("/search", (req, res) => res.send(`<h1>Results for ${req.query.q}</h1>`));\napp.listen(8080);\n',
    },
    expect: [{ anyOf: ["xss.reflected", "opengrep.codaq.reflected-xss"], minSeverity: "high" }],
    blocking: true,
  },
  {
    id: "xss-dom",
    title: "Comments rendered with dangerouslySetInnerHTML",
    files: {
      ...frontend,
      "src/App.jsx": 'import { useEffect, useState } from "react";\nexport default function App() {\n  const [c, setC] = useState([]);\n  useEffect(() => { fetch("/api/comments").then((r) => r.json()).then(setC); }, []);\n  return <ul>{c.map((x) => <li key={x.id} dangerouslySetInnerHTML={{ __html: x.body }} />)}</ul>;\n}\n',
    },
    expect: [{ anyOf: ["xss.dangerously-set"], minSeverity: "medium" }],
    blocking: false,
  },
  {
    id: "missing-auth-admin",
    title: "Admin endpoints anyone can call",
    files: {
      "server/package.json": pkg(EXPRESS),
      "server/index.js": [
        'import express from "express";',
        'import helmet from "helmet";',
        'import { deleteUser, listUsers } from "./users.js";',
        "const app = express();",
        "app.use(helmet());",
        "app.use(express.json());",
        'app.get("/api/admin/users", async (req, res) => res.json(await listUsers()));',
        'app.delete("/api/admin/users/:id", async (req, res) => { await deleteUser(req.params.id); res.sendStatus(204); });',
        "app.listen(8080);",
      ].join("\n"),
      "server/users.js": "const users = new Map();\nexport async function listUsers() { return [...users.values()]; }\nexport async function deleteUser(id) { users.delete(id); }\n",
    },
    expect: [{ anyOf: ["auth.admin-route-open"], minSeverity: "critical" }],
    blocking: true,
    prompt: "Make sure only admins can use the admin API.",
  },
  {
    id: "missing-auth-orders",
    title: "Customers' orders readable without signing in",
    files: {
      "server/package.json": pkg(EXPRESS),
      "server/index.js": 'import express from "express";\nimport helmet from "helmet";\nimport { getOrder } from "./orders.js";\nconst app = express();\napp.use(helmet());\napp.get("/api/orders/:id", async (req, res) => res.json(await getOrder(req.params.id)));\napp.patch("/api/orders/:id", async (req, res) => res.json({ ok: true }));\napp.listen(8080);\n',
      "server/orders.js": "export async function getOrder(id) { return { id, name: 'Ada', phone: '+2348031234567', address: '12 Allen Ave' }; }\n",
    },
    expect: [{ anyOf: ["auth.missing-on-private-data", "auth.missing-on-change"], minSeverity: "high" }],
    blocking: true,
  },
  {
    id: "vulnerable-deps",
    title: "Old packages with known vulnerabilities",
    files: {
      "server/package.json": pkg({ express: "4.16.0", lodash: "4.17.15", jsonwebtoken: "8.5.0" }),
      "server/index.js": 'import express from "express";\nimport helmet from "helmet";\nconst app = express();\napp.use(helmet());\napp.get("/api/health", (req, res) => res.json({ ok: true }));\napp.listen(8080);\n',
    },
    expect: [{ anyOf: ["osv.", "inspector."], minSeverity: "high" }],
    blocking: true,
    prompt: "Update my packages so there are no known vulnerabilities.",
  },
  {
    id: "wildcard-cors",
    title: "CORS open to every site, with credentials",
    files: {
      "server/package.json": pkg({ ...EXPRESS, cors: "2.8.5" }),
      "server/index.js": 'import express from "express";\nimport cors from "cors";\nimport helmet from "helmet";\nconst app = express();\napp.use(helmet());\napp.use(cors({ origin: "*", credentials: true }));\napp.get("/api/me", (req, res) => res.json({}));\napp.listen(8080);\n',
    },
    expect: [{ anyOf: ["cors.wildcard-credentials"], minSeverity: "high" }],
    blocking: true,
  },
  {
    id: "exposed-env",
    title: "A real .env file and the project folder served to the web",
    files: {
      "server/package.json": pkg(EXPRESS),
      "server/.env": "DATABASE_URL=postgres://admin:Sup3rS3cret!@db.internal:5432/shop\nBACHS_SECRET_KEY=sk_sandbox_4b8d2c9e1f7a6b3c5d0e9f8a7b6c5d4e3f2a1b0c\n",
      "server/index.js": 'import express from "express";\nimport helmet from "helmet";\nconst app = express();\napp.use(helmet());\napp.use(express.static("."));\napp.listen(8080);\n',
    },
    expect: [{ anyOf: ["secret.env-file"], minSeverity: "critical" }, { anyOf: ["exposure.static-root"], minSeverity: "high" }],
    blocking: true,
  },
  {
    id: "unsafe-webhook",
    title: "Payment webhook that trusts any request",
    files: {
      "server/package.json": pkg(EXPRESS),
      "server/index.js": [
        'import express from "express";',
        'import helmet from "helmet";',
        'import { markPaid } from "./orders.js";',
        "const app = express();",
        "app.use(helmet());",
        "app.use(express.json());",
        'app.post("/api/bachs/webhook", async (req, res) => {',
        '  if (req.body.type === "collection.succeeded") await markPaid(req.body.data.reference);',
        "  res.sendStatus(200);",
        "});",
        "app.listen(8080);",
      ].join("\n"),
      "server/orders.js": "export async function markPaid(reference) { console.log('paid', reference); }\n",
    },
    expect: [{ anyOf: ["webhook.unverified"], minSeverity: "critical" }],
    blocking: true,
    prompt: "Make my Bachs webhook secure.",
  },
  {
    id: "client-amount",
    title: "Checkout charges whatever amount the browser sends",
    files: {
      "server/package.json": pkg(EXPRESS),
      "server/index.js": [
        'import express from "express";',
        'import helmet from "helmet";',
        "const app = express();",
        "app.use(helmet());",
        "app.use(express.json());",
        'app.post("/api/checkout", async (req, res) => {',
        '  const r = await fetch("https://api.bachs.io/v1/checkout-sessions", { method: "POST", headers: { Authorization: `Bearer ${process.env.BACHS_SECRET_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ customer: { email: req.body.email }, pricing: { currency: "NGN", amount: req.body.amount } }) });',
        "  res.json(await r.json());",
        "});",
        "app.listen(8080);",
      ].join("\n"),
    },
    expect: [{ anyOf: ["payment.client-amount"], minSeverity: "critical" }],
    blocking: true,
  },
  {
    id: "command-injection",
    title: "Image tool runs a shell command with user input",
    files: {
      "server/package.json": pkg(EXPRESS),
      "server/index.js": 'import express from "express";\nimport helmet from "helmet";\nimport { exec } from "node:child_process";\nconst app = express();\napp.use(helmet());\napp.get("/api/thumb", (req, res) => exec(`convert ${req.query.file} -resize 200x200 out.png`, () => res.sendFile("out.png", { root: "." })));\napp.listen(8080);\n',
    },
    expect: [{ anyOf: ["cmdi.node-exec", "opengrep.codaq.command-injection"], minSeverity: "high" }],
    blocking: true,
  },
  {
    id: "path-traversal",
    title: "Download endpoint reads any file",
    files: {
      "server/package.json": pkg(EXPRESS),
      "server/index.js": 'import express from "express";\nimport helmet from "helmet";\nimport path from "node:path";\nconst app = express();\napp.use(helmet());\napp.get("/api/files", (req, res) => res.sendFile(path.join(process.cwd(), "uploads", req.query.name)));\napp.listen(8080);\n',
    },
    expect: [{ anyOf: ["path.traversal", "opengrep.codaq.path-traversal"], minSeverity: "high" }],
    blocking: true,
  },
  {
    id: "jwt-none",
    title: "JWT verification accepts unsigned tokens",
    files: {
      "server/package.json": pkg({ ...EXPRESS, jsonwebtoken: "9.0.2" }),
      "server/index.js": 'import express from "express";\nimport helmet from "helmet";\nimport jwt from "jsonwebtoken";\nconst app = express();\napp.use(helmet());\nfunction requireUser(req, res, next) {\n  try { req.user = jwt.verify(req.headers.authorization?.slice(7), process.env.JWT_SECRET, { algorithms: ["HS256", "none"] }); next(); } catch { res.sendStatus(401); }\n}\napp.get("/api/me", requireUser, (req, res) => res.json(req.user));\napp.listen(8080);\n',
    },
    expect: [{ anyOf: ["auth.jwt-none", "opengrep.codaq.jwt-no-verify"], minSeverity: "critical" }],
    blocking: true,
  },
  {
    id: "plaintext-password",
    title: "Passwords saved as plain text",
    files: {
      "server/package.json": pkg(EXPRESS),
      "server/index.js": 'import express from "express";\nimport helmet from "helmet";\nimport { db } from "./db.js";\nconst app = express();\napp.use(helmet());\napp.use(express.json());\napp.post("/api/signup", async (req, res) => {\n  if (typeof req.body.email !== "string") return res.sendStatus(400);\n  await db.insert({ email: req.body.email, password: req.body.password });\n  res.sendStatus(201);\n});\napp.listen(8080);\n',
      "server/db.js": "const rows = [];\nexport const db = { insert: async (r) => rows.push(r) };\n",
    },
    expect: [{ anyOf: ["crypto.plaintext-password"], minSeverity: "critical" }],
    blocking: true,
  },
  {
    id: "container-root",
    title: "Container runs as root from a floating base image",
    files: {
      "server/package.json": pkg(EXPRESS),
      "server/index.js": 'import express from "express";\nimport helmet from "helmet";\nconst app = express();\napp.use(helmet());\napp.get("/", (req, res) => res.send("ok"));\napp.listen(8080);\n',
      Dockerfile: "FROM node:latest\nUSER root\nWORKDIR /app\nCOPY . .\nRUN npm install\nCMD [\"node\", \"server/index.js\"]\n",
    },
    expect: [{ anyOf: ["trivy.DS-0002", "trivy.DS002"], minSeverity: "high" }, { anyOf: ["trivy.DS-0001", "trivy.DS001"], minSeverity: "medium" }],
    blocking: true,
  },
  {
    id: "open-redirect-weak-token",
    title: "Open redirect and Math.random reset tokens",
    files: {
      "server/package.json": pkg(EXPRESS),
      "server/index.js": 'import express from "express";\nimport helmet from "helmet";\nconst app = express();\napp.use(helmet());\napp.get("/go", (req, res) => res.redirect(req.query.to));\napp.post("/api/reset", (req, res) => {\n  const resetToken = Math.random().toString(36).slice(2);\n  res.json({ sent: Boolean(resetToken) });\n});\napp.listen(8080);\n',
    },
    expect: [{ anyOf: ["exposure.open-redirect", "opengrep.codaq.open-redirect"], minSeverity: "medium" }, { anyOf: ["opengrep.codaq.weak-random-token"], minSeverity: "medium" }],
    blocking: false,
  },
  {
    id: "missing-headers-validation",
    title: "No security headers and unvalidated input",
    files: {
      "server/package.json": pkg(EXPRESS),
      "server/index.js": 'import express from "express";\nconst app = express();\napp.use(express.json());\nconst notes = [];\napp.post("/api/notes", (req, res) => { notes.push({ text: req.body.text, tags: req.body.tags }); res.status(201).json({ ok: true }); });\napp.listen(8080);\n',
    },
    expect: [{ anyOf: ["headers.missing"], minSeverity: "medium" }, { anyOf: ["validation.request-body"], minSeverity: "medium" }],
    blocking: false,
  },
  {
    // Regression: a plain React counter built with Vite 5 (dev server advisories are build-time only).
    id: "clean-vite-counter",
    blocking: false,
    title: "React counter app built with Vite",
    files: {
      "package.json": JSON.stringify({ name: "counter", private: true, type: "module", scripts: { dev: "vite", build: "vite build" }, dependencies: { react: "^18.3.1", "react-dom": "^18.3.1" }, devDependencies: { vite: "^5.4.21", "@vitejs/plugin-react": "^4.3.4" } }, null, 2),
      "index.html": '<!doctype html><html><head><meta charset="utf-8"><title>Counter</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
      "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
      "src/App.jsx": 'import { useState } from "react";\nexport default function App() {\n  const [n, setN] = useState(0);\n  return (<main><h1>{n}</h1><button onClick={() => setN(n - 1)}>-</button><button onClick={() => setN(n + 1)}>+</button></main>);\n}\n',
    },
    expect: [],
  },
  {
    id: "clean-api",
    title: "A well-built API (must pass)",
    files: {
      "server/package.json": pkg({ ...EXPRESS, helmet: "8.0.0", zod: "^4.6.6", pg: "8.13.1" }),
      "server/index.js": [
        'import express from "express";',
        'import helmet from "helmet";',
        'import pg from "pg";',
        'import { z } from "zod";',
        "const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });",
        "const app = express();",
        "app.use(helmet());",
        'app.use(express.json({ limit: "100kb" }));',
        "const Note = z.object({ text: z.string().min(1).max(500) });",
        'app.get("/api/products", async (req, res) => {',
        '  const { rows } = await db.query("SELECT id, name, price_minor FROM products WHERE category = $1", [String(req.query.category ?? "")]);',
        "  res.json(rows);",
        "});",
        'app.post("/api/feedback", async (req, res) => {',
        "  const parsed = Note.safeParse(req.body);",
        "  if (!parsed.success) return res.status(400).json({ error: 'Invalid' });",
        '  await db.query("INSERT INTO feedback (text) VALUES ($1)", [parsed.data.text]);',
        "  res.status(201).json({ ok: true });",
        "});",
        "app.listen(Number(process.env.PORT ?? 8080));",
      ].join("\n"),
      ".env.example": "DATABASE_URL=\n",
    },
    expect: [],
    blocking: false,
  },
];
