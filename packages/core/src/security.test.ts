import { describe, expect, it } from "vitest";
import { scanFiles } from "./security.js";
import { codaqChecks } from "./app-checks.js";

const rules = (files: Record<string, string>) => scanFiles(files).map((f) => f.rule);

describe("security scan", () => {
  it("flags hardcoded secrets but not env lookups or placeholders", () => {
    expect(rules({ "a.js": 'const apiKey = "a8f9s7d6f5g4h3j2k1";' })).toContain("secret.assignment");
    expect(rules({ "a.js": "const k = 'AKIAABCDEFGHIJKLMNOP';" })).toContain("secret.aws-access-key");
    expect(rules({ "a.js": "const apiKey = process.env.API_KEY;" })).toEqual([]);
    expect(rules({ "a.py": 'API_KEY = "your-api-key-here"' })).toEqual([]);
  });

  it("flags committed .env files but allows .env.example", () => {
    expect(rules({ ".env": "DB_PASSWORD=hunter2" })).toEqual(["secret.env-file"]);
    expect(rules({ ".env.example": "DB_PASSWORD=" })).toEqual([]);
  });

  it("flags SQL built from strings and allows parameters", () => {
    expect(rules({ "db.js": "db.query(`SELECT * FROM users WHERE id = ${req.params.id}`)" })).toContain("sqli.interpolated-query");
    expect(rules({ "db.py": 'cursor.execute(f"SELECT * FROM users WHERE id = {user_id}")' })).toContain("sqli.interpolated-query");
    expect(rules({ "db.js": "db.query('SELECT * FROM users WHERE id = $1', [id])" })).toEqual([]);
    expect(rules({ "db.py": 'cursor.execute("SELECT * FROM users WHERE id = %s", (user_id,))' })).toEqual([]);
    expect(rules({ "db.py": 'cursor.execute("SELECT * FROM users WHERE id = %s" % user_id)' })).toContain("sqli.interpolated-query");
  });

  it("flags shell injection", () => {
    expect(rules({ "x.js": "exec(`convert ${file} out.png`)" })).toContain("cmdi.node-exec");
    expect(rules({ "x.py": "subprocess.run(cmd, shell=True)" })).toContain("cmdi.python-shell");
    expect(rules({ "x.js": "execFile('convert', [file, 'out.png'])" })).toEqual([]);
  });

  it("flags XSS sinks and unsafe deserialization", () => {
    expect(rules({ "a.jsx": "<div dangerouslySetInnerHTML={{ __html: post.body }} />" })).toContain("xss.dangerously-set");
    expect(rules({ "a.jsx": "<div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(post.body) }} />" })).toEqual([]);
    expect(rules({ "a.py": "data = pickle.loads(blob)" })).toContain("deser.pickle");
    expect(rules({ "a.js": "https.request({ rejectUnauthorized: false })" })).toContain("tls.disabled");
  });

  it("orders HIGH findings first", () => {
    const f = scanFiles({ "a.js": 'document.write(x);\nconst password = "s3cr3tpassw0rd";' });
    expect(f[0]!.severity).toBe("HIGH");
  });
});

describe("payment confirmation in the browser", () => {
  const page = 'const ref = params.get("reference");\nonSuccess(() => setOrder({ ...order, status: "paid" }));';
  it("flags a page that marks a payment paid itself", () => {
    expect(codaqChecks({ "src/pages/Pay.jsx": page }).some((f) => f.rule === "payment.client-confirmation")).toBe(true);
  });
  it("doesn't flag the in-browser demo backend, which stands in for the server", () => {
    const demo = 'demoRoute("POST", "/api/invoices/:id/pay", ({ body }) => { const reference = demoId(); return { ...inv, status: "paid", reference }; });';
    expect(codaqChecks({ "src/demo/index.js": demo, "src/lib/billing-demo.js": demo }).some((f) => f.rule === "payment.client-confirmation")).toBe(false);
  });
});
