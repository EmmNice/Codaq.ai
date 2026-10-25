/**
 * Lightweight static security scan (SAST) for AI-generated code.
 *
 * Runs on every file the agent writes, before it is saved. It is deliberately conservative:
 * rules target patterns that are almost always a real problem in generated code (hardcoded
 * secrets, SQL built with string interpolation, shell injection, unsafe deserialization…).
 * Findings are shown to the user and HIGH findings trigger an automatic fix request.
 */

export type Severity = "HIGH" | "MEDIUM" | "LOW";

export interface Finding {
  rule: string;
  severity: Severity;
  file: string;
  line: number;
  message: string;
}

interface Rule {
  id: string;
  severity: Severity;
  /** File extensions the rule applies to (without dot). Empty = all text files. */
  ext: string[];
  pattern: RegExp;
  message: string;
  /** Lines matching this are ignored (e.g. obvious placeholders). */
  allow?: RegExp;
}

const JS = ["js", "jsx", "ts", "tsx", "mjs", "cjs"];
const PY = ["py"];
const PLACEHOLDER = /(your[_-]?|example|placeholder|changeme|xxx+|<[^>]+>|\.\.\.|process\.env|os\.environ|getenv|import\.meta\.env|\$\{)/i;

const RULES: Rule[] = [
  // ── Secrets ────────────────────────────────────────────────────────────────
  { id: "secret.aws-access-key", severity: "HIGH", ext: [], pattern: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/, message: "AWS access key in source. Load it from an environment variable." },
  { id: "secret.private-key", severity: "HIGH", ext: [], pattern: /-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, message: "Private key in source. Store it in a secret manager." },
  { id: "secret.stripe-live", severity: "HIGH", ext: [], pattern: /\b(sk|rk)_live_[0-9a-zA-Z]{16,}/, message: "Live payment secret key (Bachs or Stripe) in source." },
  { id: "secret.github-token", severity: "HIGH", ext: [], pattern: /\b(ghp|gho|ghu|ghs|github_pat)_[0-9A-Za-z_]{20,}/, message: "GitHub token in source." },
  { id: "secret.slack-token", severity: "HIGH", ext: [], pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}/, message: "Slack token in source." },
  { id: "secret.openai-key", severity: "HIGH", ext: [], pattern: /\bsk-(proj-)?[A-Za-z0-9]{32,}/, message: "API secret key in source." },
  {
    id: "secret.assignment",
    severity: "HIGH",
    ext: [...JS, ...PY, "go", "java", "rb", "php", "kt", "swift", "rs", "cs"],
    pattern: /\b(api[_-]?key|secret[_-]?key|client[_-]?secret|access[_-]?token|auth[_-]?token|password|passwd|private[_-]?key)\b\s*[:=]\s*["'][^"'\s]{8,}["']/i,
    message: "Hardcoded credential. Read it from an environment variable instead.",
    allow: PLACEHOLDER,
  },
  // ── Injection ──────────────────────────────────────────────────────────────
  {
    id: "sqli.interpolated-query",
    severity: "HIGH",
    ext: [...JS, ...PY, "go", "java", "php", "rb", "kt", "cs"],
    pattern: /(\b(SELECT|INSERT|UPDATE|DELETE)\b[^;`'"]*\b(FROM|INTO|SET|WHERE)\b[^`'"]*(\$\{|"\s*\+|'\s*\+|["']\s*%\s*[\w(]|\{[a-z_]+\}|\+\s*[a-z_]+))|(\.(query|execute|raw|exec)\s*\(\s*f["'])|(\.(query|execute|raw)\s*\(\s*`[^`]*\$\{)/i,
    message: "SQL built with string interpolation. Use parameterized queries ($1 / ? placeholders).",
  },
  { id: "cmdi.node-exec", severity: "HIGH", ext: JS, pattern: /\b(exec|execSync|spawn|spawnSync)\s*\(\s*(`[^`]*\$\{|[^,)]*\+\s*\w)/, message: "Shell command built from variables. Use execFile/spawn with an argument array and validate input." },
  { id: "cmdi.python-shell", severity: "HIGH", ext: PY, pattern: /subprocess\.\w+\([^)]*shell\s*=\s*True|\bos\.(system|popen)\s*\(/, message: "Shell execution in Python. Use subprocess.run([...]) without shell=True." },
  { id: "cmdi.go-shell", severity: "MEDIUM", ext: ["go"], pattern: /exec\.Command\(\s*"(sh|bash|cmd)"\s*,\s*"(-c|\/c)"/, message: "Shell invocation with -c. Pass arguments directly to exec.Command." },
  { id: "code.eval", severity: "HIGH", ext: [...JS, ...PY], pattern: /(^|[^\w.])(eval|exec)\s*\(\s*[^)"'`\s]|new\s+Function\s*\(/, message: "Dynamic code execution (eval / new Function / exec) on non-constant input.", allow: /\b(regex|RegExp|\.exec\()/ },
  // ── XSS ────────────────────────────────────────────────────────────────────
  { id: "xss.dangerously-set", severity: "MEDIUM", ext: JS, pattern: /dangerouslySetInnerHTML\s*=\s*\{\{\s*__html:(?!\s*DOMPurify\.sanitize)/, message: "dangerouslySetInnerHTML without sanitization. Sanitize with DOMPurify or render text." },
  { id: "xss.inner-html", severity: "MEDIUM", ext: [...JS, "html"], pattern: /\.(innerHTML|outerHTML)\s*=\s*(?!["'`]\s*["'`]|["'][^"'$]*["'];?$)/, message: "Assigning to innerHTML. Use textContent or sanitize first." },
  { id: "xss.document-write", severity: "MEDIUM", ext: [...JS, "html"], pattern: /document\.write\s*\(/, message: "document.write can inject unescaped content." },
  // ── Unsafe deserialization / crypto / transport ────────────────────────────
  { id: "deser.pickle", severity: "HIGH", ext: PY, pattern: /\bpickle\.loads?\s*\(/, message: "pickle on untrusted data allows code execution. Use JSON." },
  { id: "deser.yaml", severity: "MEDIUM", ext: PY, pattern: /\byaml\.load\s*\((?![^)]*SafeLoader)/, message: "yaml.load without SafeLoader. Use yaml.safe_load." },
  { id: "tls.disabled", severity: "HIGH", ext: [...JS, ...PY, "go"], pattern: /rejectUnauthorized\s*:\s*false|verify\s*=\s*False|InsecureSkipVerify\s*:\s*true|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*["']?0/, message: "TLS certificate verification disabled." },
  { id: "crypto.weak-hash-password", severity: "MEDIUM", ext: [...JS, ...PY], pattern: /(md5|sha1)\s*\(?[^)\n]*password|createHash\(\s*["'](md5|sha1)["']\)[^\n]*password/i, message: "Weak hash for passwords. Use bcrypt, scrypt or argon2." },
  { id: "cors.wildcard-credentials", severity: "MEDIUM", ext: [...JS, ...PY], pattern: /origin\s*:\s*["']\*["'][^\n]*credentials\s*:\s*true|allow_origins\s*=\s*\[\s*["']\*["']\s*\][^\n]*allow_credentials\s*=\s*True/, message: "CORS allows any origin with credentials." },
  // ── Cookies ────────────────────────────────────────────────────────────────
  { id: "cookie.insecure", severity: "LOW", ext: JS, pattern: /(res\.cookie|cookies\.set|setCookie)\s*\([^)]*\)/, message: "Cookie set without httpOnly, secure and sameSite.", allow: /httpOnly\s*:\s*true[\s\S]*secure|secure[\s\S]*httpOnly\s*:\s*true/ },
  // ── Path traversal ─────────────────────────────────────────────────────────
  { id: "path.traversal", severity: "MEDIUM", ext: [...JS, ...PY], pattern: /(readFile|readFileSync|createReadStream|sendFile|download|open)\s*\([^\n]*(req\.(params|query|body)|request\.(args|form|GET|POST))/, message: "File path built from request input. Normalize and confine it to an allowed directory." },
];

const SCANNABLE = /\.(jsx?|tsx?|mjs|cjs|py|go|java|kt|swift|rs|rb|php|cs|html|vue|svelte|env|ya?ml|json|toml|sh)$/;

export function scanFiles(files: Record<string, string>): Finding[] {
  const findings: Finding[] = [];
  for (const [file, content] of Object.entries(files)) {
    const isEnvFile = /(^|\/)\.env(\.[\w-]+)?$/.test(file);
    if (!SCANNABLE.test(file) && !isEnvFile) continue;
    if (isEnvFile && !file.endsWith(".example")) {
      findings.push({ rule: "secret.env-file", severity: "HIGH", file, line: 1, message: "Real .env files must not be committed. Provide .env.example with placeholder values instead." });
      continue;
    }
    const ext = file.split(".").pop()!.toLowerCase();
    const lines = content.split("\n");
    for (const rule of RULES) {
      if (rule.ext.length && !rule.ext.includes(ext)) continue;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (line.length > 2000) continue; // minified / data blobs
        if (!rule.pattern.test(line)) continue;
        if (rule.allow?.test(line)) continue;
        if (/codaq-ignore/.test(line)) continue;
        findings.push({ rule: rule.id, severity: rule.severity, file, line: i + 1, message: rule.message });
        break; // one finding per rule per file is enough to act on
      }
    }
  }
  const order: Record<Severity, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 };
  return findings.sort((a, b) => order[a.severity] - order[b.severity]);
}

export function summarizeFindings(findings: Finding[]) {
  return {
    high: findings.filter((f) => f.severity === "HIGH").length,
    medium: findings.filter((f) => f.severity === "MEDIUM").length,
    low: findings.filter((f) => f.severity === "LOW").length,
  };
}
