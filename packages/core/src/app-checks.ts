/**
 * Codaq's checks for generated apps (run in-process on every build). They look at the app as a
 * whole, not just single lines: authentication on sensitive routes, input validation, secrets
 * reaching the browser, security headers, CORS, parameterized SQL, webhook verification and
 * payment amounts. Each finding explains the risk and the fix in plain words.
 */
import { fingerprintOf, maskSecrets, type GateCategory, type GateFinding, type GateSeverity } from "./security-gate.js";
import { scanFiles, type Finding } from "./security.js";

type Files = Record<string, string>;

const CODE = /\.(m?[jt]sx?|cjs|py)$/;
const SERVER_DIR = /^(server|backend|api|functions|netlify\/functions|app|src\/server|pages\/api|src\/pages\/api|app\/api)\//;
const isServerFile = (p: string, c: string) =>
  CODE.test(p) && (SERVER_DIR.test(p) || /\bfrom\s+["'](express|fastify|koa|hono|node:http|http)["']|require\(["'](express|fastify|koa|http)["']\)|createServer\(|from\s+(flask|fastapi|django)|import\s+(flask|fastapi)/.test(c));
const isBrowserFile = (p: string) => /^(src|app|components|pages|public)\//.test(p) && !/^(src\/server|pages\/api|app\/api|src\/pages\/api)\//.test(p) && /\.(m?[jt]sx?|html|vue|svelte)$/.test(p);

const lineOf = (content: string, index: number) => content.slice(0, index).split("\n").length;
const lineText = (content: string, line: number) => (content.split("\n")[line - 1] ?? "").trim().slice(0, 240);

function finding(f: Omit<GateFinding, "fingerprint" | "tool" | "snippet"> & { snippet?: string }): GateFinding {
  const snippet = f.snippet === undefined ? undefined : maskSecrets(f.snippet);
  const base = { ...f, tool: "codaq" as const, snippet };
  return { ...base, fingerprint: fingerprintOf(base) };
}

// ── Line rules from security.ts, re-expressed with categories, severities and fixes ───────────

const LINE_RULES: Record<string, { category: GateCategory; severity: GateSeverity; title: string; fix: string }> = {
  "secret.aws-access-key": { category: "secret", severity: "critical", title: "AWS access key in the code", fix: "Remove it, rotate the key in AWS IAM, and read credentials from the environment." },
  "secret.private-key": { category: "secret", severity: "critical", title: "Private key in the code", fix: "Remove it, issue a new key, and load it from a secret (request_secret)." },
  "secret.stripe-live": { category: "secret", severity: "critical", title: "Live payment secret key in the code", fix: "Remove it, roll the key in the provider dashboard, and read it from an environment variable." },
  "secret.github-token": { category: "secret", severity: "critical", title: "GitHub token in the code", fix: "Revoke the token on GitHub and read it from an environment variable." },
  "secret.slack-token": { category: "secret", severity: "high", title: "Slack token in the code", fix: "Revoke it and read it from an environment variable." },
  "secret.openai-key": { category: "secret", severity: "critical", title: "AI provider API key in the code", fix: "Revoke the key and read it from an environment variable on the server only." },
  "secret.assignment": { category: "secret", severity: "high", title: "Hard-coded password or API key", fix: "Move the value into an environment variable (request_secret) and read process.env / os.environ." },
  "secret.env-file": { category: "exposure", severity: "critical", title: "A real .env file is part of the project", fix: "Delete .env, keep only .env.example with empty values, and store secrets with request_secret." },
  "sqli.interpolated-query": { category: "injection", severity: "high", title: "SQL built from strings", fix: "Use placeholders ($1, $2 or ?) and pass values as parameters." },
  "cmdi.node-exec": { category: "injection", severity: "high", title: "Shell command built from variables", fix: "Use execFile/spawn with an argument array and validate the input." },
  "cmdi.python-shell": { category: "injection", severity: "high", title: "Shell execution in Python", fix: "Use subprocess.run([...]) without shell=True." },
  "cmdi.go-shell": { category: "injection", severity: "medium", title: "Shell invoked with -c", fix: "Pass arguments directly to exec.Command." },
  "code.eval": { category: "injection", severity: "high", title: "Dynamic code execution", fix: "Remove eval / new Function / exec on non-constant input; parse data with JSON.parse instead." },
  "xss.dangerously-set": { category: "xss", severity: "medium", title: "HTML inserted without sanitizing", fix: "Render text, or sanitize with DOMPurify.sanitize() first." },
  "xss.inner-html": { category: "xss", severity: "medium", title: "innerHTML assignment", fix: "Use textContent, or sanitize the HTML first." },
  "xss.document-write": { category: "xss", severity: "medium", title: "document.write", fix: "Build elements with the DOM API or React instead." },
  "deser.pickle": { category: "injection", severity: "high", title: "pickle on untrusted data", fix: "Use JSON for data that comes from users." },
  "deser.yaml": { category: "injection", severity: "medium", title: "yaml.load without SafeLoader", fix: "Use yaml.safe_load." },
  "tls.disabled": { category: "crypto", severity: "high", title: "Certificate checks turned off", fix: "Remove rejectUnauthorized:false / verify=False; fix the certificate instead." },
  "crypto.weak-hash-password": { category: "crypto", severity: "high", title: "Passwords hashed with MD5/SHA-1", fix: "Use bcrypt, scrypt or argon2 for passwords." },
  "cors.wildcard-credentials": { category: "cors", severity: "high", title: "CORS allows any site with credentials", fix: "List the exact origins allowed (e.g. from a CORS_ORIGINS variable)." },
  "cookie.insecure": { category: "auth", severity: "low", title: "Cookie without httpOnly/secure/sameSite", fix: "Set { httpOnly: true, secure: true, sameSite: 'lax' }." },
  "path.traversal": { category: "injection", severity: "high", title: "File path from request input", fix: "Normalize the path and confine it to an allowed folder, or look files up by id." },
};

function fromLineRule(f: Finding, files: Files): GateFinding {
  const meta = LINE_RULES[f.rule] ?? { category: "config" as const, severity: f.severity.toLowerCase() as GateSeverity, title: f.rule, fix: f.message };
  const code = lineText(files[f.file] ?? "", f.line);
  // SQL built from request input is directly exploitable.
  const severity = f.rule === "sqli.interpolated-query" && /\$\{\s*req\.|\+\s*req\.|request\.(args|form|json)/.test(code) ? "critical" : meta.severity;
  return finding({ rule: f.rule, severity, category: meta.category, file: f.file, line: f.line, title: meta.title, explanation: f.message, fix: meta.fix, snippet: code });
}

// ── App-level checks ──────────────────────────────────────────────────────────────────────

const GUARD = /\b(require(User|Admin|Auth|Role|Staff|Login|Session)|authenticate|isAuthenticated|ensureAuth\w*|verifyToken|verifyJwt|checkAuth|protect(ed)?|authMiddleware|auth\b|withAuth|jwtAuth|passport\.authenticate|login_required|Depends\(\s*get_current_user|current_user)\b/;
const SENSITIVE_PATH = /\/(admin|dashboard|users?|accounts?|orders?|payments?|invoices?|bookings?|students?|members?|staff|settings|reports?|customers?|transactions?|withdraw\w*|payouts?|refunds?|wallet)\b/i;
const PUBLIC_PATH = /\/(auth|login|signin|signup|register|otp|verify|webhooks?|health|track|public|products|menu|catalog(ue)?|availability)\b/i;

/**
 * Middleware the file defines from a guard, by any name: `const requireReception = requireRole("reception")`,
 * `const staffOnly = authenticate(...)`. Without this, routes guarded by such names were reported as
 * open, which sent the agent into needless security fixes.
 */
function localGuards(content: string): RegExp | null {
  const names = [...content.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$.]*)\s*\(/g)].filter((m) => GUARD.test(m[2]!) || /^require[A-Z]/.test(m[2]!)).map((m) => m[1]!);
  return names.length ? new RegExp(`\\b(${names.join("|")})\\b`) : null;
}

function routeChecks(path: string, content: string): GateFinding[] {
  const out: GateFinding[] = [];
  const local = localGuards(content);
  /** Any `requireSomething` middleware (requireReception, requireDoctor…) counts as a guard; `require(` (CommonJS) doesn't. */
  const guarded = (rest: string) => GUARD.test(rest) || /\brequire[A-Z]\w*\b/.test(rest) || Boolean(local?.test(rest));
  // app.post("/api/admin/x", handler) | router.delete('/orders/:id', ...)
  const re = /\b(app|router|api|server|fastify)\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]\s*,([^\n]*)/g;
  const fileGuarded = /\b(app|router)\.use\(\s*(require\w+|authenticate|verifyToken|auth\w*|protect\w*)\b/.test(content);
  for (const m of content.matchAll(re)) {
    const [, , method, route, rest] = m;
    if (PUBLIC_PATH.test(route!) && !/\/admin/i.test(route!)) continue;
    const mutating = method !== "get";
    const sensitive = SENSITIVE_PATH.test(route!);
    if (!sensitive) continue;
    if (guarded(rest!) || fileGuarded) continue;
    // The handler itself may check (e.g. const user = await currentUser(req); if (!user) …).
    const after = content.slice(m.index!, m.index! + 900);
    if (/currentUser\(|req\.user\b|getUser\(|getSession\(|verify(Token|Jwt)?\(|jwt\.verify|auth\(\)|Unauthorized|401|403/.test(after)) continue;
    // Public by design: rate-limited lookups/creates keyed by something only the customer has
    // (an unguessable reference, or an order code plus their phone number). Never for changes
    // like PUT/PATCH/DELETE or admin routes.
    if ((method === "get" || method === "post") && !/\/(admin|refunds?|withdraw\w*|payouts?|users?|accounts?|wallet|settings)\b/i.test(route!) && /\b(hit|rateLimit|limiter|limit)\(/.test(after.slice(0, 500))) continue;
    const line = lineOf(content, m.index!);
    const admin = /\/admin/i.test(route!);
    out.push(
      finding({
        rule: admin ? "auth.admin-route-open" : mutating ? "auth.missing-on-change" : "auth.missing-on-private-data",
        severity: admin || mutating ? "critical" : "high",
        category: "auth",
        file: path,
        line,
        title: admin ? `Admin route ${method!.toUpperCase()} ${route} has no sign-in check` : `${method!.toUpperCase()} ${route} works without signing in`,
        explanation: admin
          ? "Anyone on the internet can call this admin endpoint: there's no check that the caller is signed in and is an admin."
          : mutating
            ? "Anyone can change data through this endpoint without signing in."
            : "Anyone can read this private data without signing in.",
        fix: admin
          ? "Add a server-side guard to the route (e.g. requireAdmin middleware)."
          : method === "get" || method === "post"
            ? "If customers must use this without an account (booking, order tracking, looking up a booking with its reference and phone number), keep it public but rate-limit it (e.g. hit() or rateLimit in the handler) and require the reference and phone; never add a staff sign-in to it. Otherwise add a server-side guard (requireUser / requireRole) and check the record belongs to the signed-in user."
            : "Add a server-side guard to the route (e.g. requireUser / requireRole middleware) and check that the record belongs to the signed-in user.",
        snippet: lineText(content, line),
      }),
    );
  }
  return out;
}

function validationCheck(path: string, content: string): GateFinding[] {
  // Only fields read straight off the body here; a body handed whole to a service is checked there.
  if (!/req\.body\.\w|req\.body\[|\{[^}]*\}\s*=\s*req\.body\b|request\.(json|form)\[|request\.form\.get/.test(content)) return [];
  const validates = /\b(z\.|zod|joi|yup|ajv|validate\(|validator|checkSchema|express-validator|typeof\s+[\w.]+\s*[!=]==|Number\.isSafeInteger|Number\.isInteger|normalize\w+\(|cleanText\(|pydantic|BaseModel|class\s+\w+\(BaseModel\)|marshmallow|isValid\w*\(|safeParse|parse\(req\.body\))/.test(content);
  if (validates) return [];
  const idx = content.search(/req\.body\.\w|req\.body\[|\{[^}]*\}\s*=\s*req\.body\b|request\.(json|form)/);
  const line = lineOf(content, idx);
  return [
    finding({
      rule: "validation.request-body",
      severity: "medium",
      category: "validation",
      file: path,
      line,
      title: "Request data is used without validation",
      explanation: "Values from the request body are used as-is. Unexpected types or sizes can crash the server or corrupt data.",
      fix: "Validate every field (type, length, allowed values) before using it, e.g. with zod or explicit checks, and return 400 with a clear message.",
      snippet: lineText(content, line),
    }),
  ];
}

function headersAndCors(serverFiles: [string, string][]): GateFinding[] {
  const out: GateFinding[] = [];
  const all = serverFiles.map(([, c]) => c).join("\n");
  const isNode = serverFiles.some(([p]) => /\.(m?[jt]s|cjs)$/.test(p));
  const isPy = serverFiles.some(([p]) => p.endsWith(".py"));
  const listens = /\.listen\(|createServer\(|uvicorn|app\.run\(|serve\(/.test(all);
  if (listens && isNode && !/helmet\(|x-content-type-options|X-Content-Type-Options|SECURITY_HEADERS|setHeader\(\s*["']x-frame-options/i.test(all)) {
    const [p, c] = serverFiles.find(([, c]) => /\.listen\(|createServer\(/.test(c)) ?? serverFiles[0]!;
    const line = lineOf(c, Math.max(0, c.search(/\.listen\(|createServer\(/)));
    out.push(
      finding({
        rule: "headers.missing",
        severity: "medium",
        category: "headers",
        file: p,
        line,
        title: "No security headers",
        explanation: "Responses don't send headers like X-Content-Type-Options, X-Frame-Options and a Content-Security-Policy, which protect against clickjacking and content sniffing.",
        fix: "Add helmet() (Express) or set the headers in one middleware for every response.",
        snippet: lineText(c, line),
      }),
    );
  }
  if (isPy && /from\s+flask|import\s+flask/.test(all)) {
    for (const [p, c] of serverFiles) {
      const m = /app\.run\([^)]*debug\s*=\s*True/.exec(c);
      if (m) {
        const line = lineOf(c, m.index);
        out.push(finding({ rule: "config.flask-debug", severity: "high", category: "config", file: p, line, title: "Flask debug mode is on", explanation: "Debug mode exposes an interactive console that lets anyone run code on the server.", fix: "Remove debug=True (read it from an environment variable that is off in production).", snippet: lineText(c, line) }));
      }
    }
  }
  for (const [p, c] of serverFiles) {
    const patterns: [RegExp, string][] = [
      [/\bcors\(\s*\)/, "cors() with no options allows every website"],
      [/origin\s*:\s*["']\*["']/, "origin: '*' allows every website"],
      [/["']Access-Control-Allow-Origin["']\s*,\s*["']\*["']/i, "Access-Control-Allow-Origin: * allows every website"],
      [/allow_origins\s*=\s*\[\s*["']\*["']\s*\]/, "allow_origins=['*'] allows every website"],
      [/origin\s*:\s*true\b/, "origin: true reflects any website"],
    ];
    for (const [re, why] of patterns) {
      const m = re.exec(c);
      if (!m) continue;
      const line = lineOf(c, m.index);
      const withCreds = /credentials\s*:\s*true|allow_credentials\s*=\s*True|Allow-Credentials["']\s*,\s*["']true/i.test(c);
      out.push(
        finding({
          rule: withCreds ? "cors.wildcard-credentials" : "cors.wildcard",
          severity: withCreds ? "high" : "medium",
          category: "cors",
          file: p,
          line,
          title: withCreds ? "CORS allows any website, with credentials" : "CORS allows any website",
          explanation: `${why}${withCreds ? ", and cookies/tokens are allowed too, so other sites can act as the signed-in user." : ". Other sites can call this API from a visitor's browser."}`,
          fix: "Allow only the app's own origins, e.g. read them from a CORS_ORIGINS environment variable.",
          snippet: lineText(c, line),
        }),
      );
      break;
    }
  }
  return out;
}

function webhookChecks(path: string, content: string): GateFinding[] {
  const out: GateFinding[] = [];
  const re = /\.(post|all)\(\s*["'`]([^"'`]*webhook[^"'`]*)["'`]/gi;
  for (const m of content.matchAll(re)) {
    const body = content.slice(m.index!, m.index! + 2500);
    const verifies = /createHmac|timingSafeEqual|safeEqual|verifyWebhook|constructEvent|x-bachs-signature|stripe-signature|verifySignature|handleWebhook\(/i.test(body) || /handleWebhook\(|verifyWebhook\(/.test(content);
    if (verifies) continue;
    const line = lineOf(content, m.index!);
    out.push(
      finding({
        rule: "webhook.unverified",
        severity: "critical",
        category: "webhook",
        file: path,
        line,
        title: `Webhook ${m[2]} doesn't check the signature`,
        explanation: "Anyone can send a fake 'payment successful' event to this URL and get orders marked as paid.",
        fix: "Verify the provider's signature over the raw body (e.g. HMAC-SHA256 X-Bachs-Signature-V2), process each event once, and confirm the payment with the provider's API. The payments module does all of this (add_module payments).",
        snippet: lineText(content, line),
      }),
    );
  }
  return out;
}

function paymentChecks(path: string, content: string, browser: boolean): GateFinding[] {
  const out: GateFinding[] = [];
  // Amount taken from the client and sent to a payment provider.
  const m = /(amount|amount_minor|amountMinor|price|total)\s*:\s*(Number\()?\s*req\.body\.(amount|price|total)\b/.exec(content);
  if (m && /bachs|stripe|payment|initialize|checkout|transaction|charge/i.test(content)) {
    const line = lineOf(content, m.index);
    out.push(
      finding({
        rule: "payment.client-amount",
        severity: "critical",
        category: "payment",
        file: path,
        line,
        title: "The payment amount comes from the browser",
        explanation: "A customer can change the amount in their browser and pay ₦1 for anything.",
        fix: "Look the price up on the server from your own data (order, product, invoice) and ignore any amount the browser sends.",
        snippet: lineText(content, line),
      }),
    );
  }
  // Browser code holding a payment secret key.
  if (browser) {
    const s = /\b(sk_(test|live)_[0-9A-Za-z]{8,}|FLWSECK(_TEST)?-[0-9A-Za-z]{8,})/.exec(content);
    if (s) {
      const line = lineOf(content, s.index);
      out.push(finding({ rule: "payment.secret-in-browser", severity: "critical", category: "secret", file: path, line, title: "Payment secret key in browser code", explanation: "Everything in browser code is public: anyone can copy this key and move money from your account.", fix: "Remove the key, roll it in the provider dashboard, and only use it on the server (request_secret).", snippet: lineText(content, line) }));
    }
    // The in-browser demo backend (demoRoute handlers, src/demo/) stands in for the server when no
    // API_URL is set and only simulates payments; its "paid" is the fake server's answer, not a page
    // skipping verification (live, clinic acceptance 2026-10-31: the billing demo route blocked Phase 4).
    const demoServer = /(^|\/)demo\//.test(path) || /\bdemoRoute\(/.test(content);
    const fake = demoServer ? null : /status\s*[:=]\s*["'](paid|success)["']/.exec(content);
    if (fake && /(reference|trxref|tx_ref|callback|onSuccess)/.test(content) && !/api\(|fetch\(|verify|waitForPayment/.test(content.slice(Math.max(0, fake.index - 600), fake.index + 200))) {
      const line = lineOf(content, fake.index);
      out.push(finding({ rule: "payment.client-confirmation", severity: "high", category: "payment", file: path, line, title: "The browser decides that a payment succeeded", explanation: "The page marks the payment as paid without asking the server, so a customer can skip paying.", fix: "After the provider redirects back, ask your server to verify the payment with the provider, and show the server's answer.", snippet: lineText(content, line) }));
    }
  }
  return out;
}

function browserSecretChecks(path: string, content: string): GateFinding[] {
  const out: GateFinding[] = [];
  const re = /(import\.meta\.env|process\.env)\.((VITE_|NEXT_PUBLIC_|REACT_APP_)?[A-Z0-9_]*(SECRET|PRIVATE|PASSWORD|SERVICE_ROLE|SK_|_SK\b)[A-Z0-9_]*)/g;
  for (const m of content.matchAll(re)) {
    const line = lineOf(content, m.index!);
    out.push(
      finding({
        rule: "secret.browser-env",
        severity: "high",
        category: "secret",
        file: path,
        line,
        title: `Secret ${m[2]} used in browser code`,
        explanation: "Browser code is sent to every visitor, so any secret it reads is public.",
        fix: "Use the secret only on the server; give the browser a server endpoint instead.",
        snippet: lineText(content, line),
      }),
    );
    break;
  }
  return out;
}

function exposureChecks(path: string, content: string): GateFinding[] {
  const out: GateFinding[] = [];
  const m = /express\.static\(\s*(["'`]\.?\/?["'`]|__dirname\s*\)|process\.cwd\(\)|path\.join\(\s*__dirname\s*,\s*["']\.\.?["']\s*\))/.exec(content);
  if (m) {
    const line = lineOf(content, m.index);
    out.push(finding({ rule: "exposure.static-root", severity: "high", category: "exposure", file: path, line, title: "The whole project folder is served to the web", explanation: "Serving the project root makes files like .env, the database and source code downloadable.", fix: "Serve only the built frontend folder (e.g. express.static('dist')).", snippet: lineText(content, line) }));
  }
  const pw = /(password|passwd)\s*:\s*req\.body\.(password|passwd)\b/.exec(content);
  if (pw && !/bcrypt|argon2|scrypt|hash\(/.test(content)) {
    const line = lineOf(content, pw.index);
    out.push(finding({ rule: "crypto.plaintext-password", severity: "critical", category: "crypto", file: path, line, title: "Passwords are stored as plain text", explanation: "If the database leaks, every user's password leaks with it.", fix: "Hash passwords with bcrypt, scrypt or argon2 before storing them, and compare with the library's verify function.", snippet: lineText(content, line) }));
  }
  const jwtNone = /algorithms\s*:\s*\[[^\]]*["']none["']/i.exec(content);
  if (jwtNone) {
    const line = lineOf(content, jwtNone.index);
    out.push(finding({ rule: "auth.jwt-none", severity: "critical", category: "auth", file: path, line, title: "JWT accepts the 'none' algorithm", explanation: "Anyone can forge a token without the key.", fix: "Allow only the algorithm you sign with, e.g. algorithms: ['HS256'].", snippet: lineText(content, line) }));
  }
  const decode = /jwt\.decode\(/.exec(content);
  if (decode && !/jwt\.verify\(/.test(content)) {
    const line = lineOf(content, decode.index);
    out.push(finding({ rule: "auth.jwt-decode-only", severity: "high", category: "auth", file: path, line, title: "Tokens are decoded but never verified", explanation: "jwt.decode doesn't check the signature, so forged tokens are accepted.", fix: "Use jwt.verify(token, secret) and reject tokens that fail.", snippet: lineText(content, line) }));
  }
  const xss = /res\.send\(\s*[`"'][^`"']*<[^>]+>[^`]*\$\{\s*req\.(query|params|body)/.exec(content);
  if (xss) {
    const line = lineOf(content, xss.index);
    out.push(finding({ rule: "xss.reflected", severity: "high", category: "xss", file: path, line, title: "User input is put straight into HTML", explanation: "An attacker can send a link that runs their script in your users' browsers.", fix: "Escape the value (or send JSON and render it with React), never interpolate request data into HTML.", snippet: lineText(content, line) }));
  }
  const redirect = /res\.redirect\(\s*req\.(query|body|params)\.\w+\s*\)/.exec(content);
  if (redirect) {
    const line = lineOf(content, redirect.index);
    out.push(finding({ rule: "exposure.open-redirect", severity: "medium", category: "exposure", file: path, line, title: "Redirect to any address from the request", explanation: "Attackers can use your domain to send people to phishing pages.", fix: "Only redirect to paths on your own site or to an allow-list.", snippet: lineText(content, line) }));
  }
  return out;
}

/** All Codaq checks for a project. */
export function codaqChecks(files: Files): GateFinding[] {
  const out: GateFinding[] = scanFiles(files).map((f) => fromLineRule(f, files));
  const serverFiles = Object.entries(files).filter(([p, c]) => isServerFile(p, c) && !/(^|\/)(node_modules|dist|build|\.git)\//.test(p) && !/\.(test|spec)\.[jt]sx?$/.test(p));
  for (const [p, c] of serverFiles) {
    out.push(...routeChecks(p, c), ...validationCheck(p, c), ...webhookChecks(p, c), ...paymentChecks(p, c, false), ...exposureChecks(p, c));
  }
  out.push(...headersAndCors(serverFiles));
  for (const [p, c] of Object.entries(files)) {
    if (!isBrowserFile(p)) continue;
    out.push(...browserSecretChecks(p, c), ...paymentChecks(p, c, true));
  }
  return out;
}
