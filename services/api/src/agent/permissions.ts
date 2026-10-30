/**
 * Which agent steps need the user's permission.
 *
 * The workspace container is disposable, so most commands can't hurt the project. What can is
 * anything that changes what the user keeps or ships:
 *   - deleting a file the user already had,
 *   - replacing most of a substantial existing file in one go,
 *   - adding a dependency that is obscure, brand new or doesn't exist (supply-chain risk) — judged
 *     by real weekly downloads, so ordinary tooling (vite plugins, postcss…) never prompts,
 *   - writing migrations/SQL that destroy data (DROP TABLE, DROP COLUMN, TRUNCATE…),
 *   - commands that destroy data or rewrite history wherever they point (prisma migrate reset,
 *     DROP DATABASE, git push --force…).
 *   - adding payments (Stripe, PayPal…) or a paid third-party service (OpenAI, Twilio, SendGrid…),
 *   - changing a database schema the user already had (their data lives in it).
 * The model can also ask on its own (request_permission) for judgement calls such as removing a
 * feature or a full redesign. In autonomous mode every request is approved without asking.
 */
import { POPULAR_NPM, POPULAR_PYPI } from "./packages.js";
import { applyEdit } from "./edit.js";

export type PermissionKind = "delete" | "rewrite" | "dependency" | "destructive-data" | "destructive-command" | "agent" | "git-push" | "paid-media" | "payments" | "paid-service" | "schema-change";

export interface PermissionRequest {
  /** Stable for the same action, so an approval isn't asked for twice in one task. */
  key: string;
  kind: PermissionKind;
  title: string;
  detail: string;
}

export interface PermissionContext {
  /** Files as they were when the task started (the user's work). */
  startFiles: Record<string, string>;
  /** Files right now. */
  files: Record<string, string>;
  /** Weekly downloads (0 = doesn't exist, null = unknown). Without it, dependencies never prompt. */
  popularity?: (name: string, ecosystem: "npm" | "pypi") => Promise<number | null>;
}

/** Below this many weekly downloads a new dependency needs the user's OK. */
export const MIN_WEEKLY_DOWNLOADS = 5_000;

const REWRITE_MIN_LINES = 80;
const REWRITE_CHANGED_FRACTION = 0.6;
const DESTRUCTIVE_SQL = /\b(drop\s+(table|column|database|schema|index)|truncate\s+(table\s+)?\w|delete\s+from\s+\w+\s*(;|$))/im;
const DESTRUCTIVE_COMMAND: [RegExp, string][] = [
  [/\bprisma\s+(migrate\s+reset|db\s+push\s+[^\n]*--force-reset|db\s+push\s+[^\n]*--accept-data-loss)/, "reset the database"],
  [/\b(drop\s+database|dropdb)\b/i, "drop a database"],
  [/\b(db:drop|db:reset|migrate:fresh|migrate:reset)\b/, "reset the database"],
  [/\bgit\s+push\b[^\n]*(--force|\s-f\b)/, "force-push git history"],
  [/\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f)/, "discard git changes"],
];

const manifestDeps = (path: string, content: string | undefined): Set<string> => {
  if (content === undefined) return new Set();
  if (/(^|\/)package\.json$/.test(path)) {
    try {
      const pkg = JSON.parse(content) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      return new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
    } catch {
      return new Set();
    }
  }
  if (/(^|\/)requirements(-\w+)?\.txt$/.test(path)) {
    return new Set(
      content
        .split("\n")
        .map((l) => l.replace(/#.*/, "").trim().split(/[<>=!~\[;\s]/)[0]!.toLowerCase())
        .filter(Boolean),
    );
  }
  return new Set();
};

const known = (name: string, python: boolean) =>
  python ? POPULAR_PYPI.includes(name.toLowerCase()) : POPULAR_NPM.includes(name) || name.startsWith("@types/") || name.startsWith("@radix-ui/") || name.startsWith("@tanstack/");

/** Packages that take money from the app's customers. */
const PAYMENT_PACKAGES = /^(stripe|@stripe\/.+|paypal-rest-sdk|@paypal\/.+|braintree|square|@square\/.+|@lemonsqueezy\/.+|@paddle\/.+|razorpay|mollie-api-node|@mollie\/.+|paystack|flutterwave-node-v3)$/i;
/** Packages for services that bill the app owner per use. */
const PAID_SERVICE_PACKAGES = /^(openai|@anthropic-ai\/sdk|@google\/generative-ai|@google\/genai|cohere-ai|@mistralai\/.+|replicate|twilio|@sendgrid\/.+|resend|mailgun\.js|mailgun-js|postmark|@vonage\/.+|algoliasearch|@algolia\/.+|pusher|@pusher\/.+|@elevenlabs\/.+|elevenlabs|groq-sdk|together-ai|@aws-sdk\/client-(ses|sns|bedrock-runtime))$/i;
const PAID_SERVICE_NAMES: Record<string, string> = { openai: "OpenAI", "@anthropic-ai/sdk": "Anthropic", twilio: "Twilio", resend: "Resend", replicate: "Replicate", postmark: "Postmark" };
const SCHEMA_FILE = /(^|\/)(schema\.prisma|schema\.sql|.*\.sql|drizzle\/.*\.ts|.*schema\.(ts|js)|models\.py|migrations\/.+)$/i;
const SCHEMA_CHANGE = /\b(create\s+table|alter\s+table|add\s+column|drop\s+column|rename\s+column|create\s+index)\b|^\s*model\s+\w+\s*\{|pgTable\(|sqliteTable\(|mysqlTable\(|models\.Model\b/im;

/** Every dependency the edit adds (popular or not). */
function addedDependencies(path: string, before: string | undefined, after: string): string[] {
  const old = manifestDeps(path, before);
  return [...manifestDeps(path, after)].filter((d) => !old.has(d));
}

function moneyGate(names: string[], where: string): PermissionRequest | null {
  const pay = names.filter((n) => PAYMENT_PACKAGES.test(n));
  if (pay.length) {
    return { key: `payments:${pay.sort().join(",")}`, kind: "payments", title: `Add payments (${pay.join(", ")})`, detail: `${where}. The app would take real money from its users. You'll need an account with the payment provider and its keys; test mode is used until you switch it.` };
  }
  const paid = names.filter((n) => PAID_SERVICE_PACKAGES.test(n));
  if (paid.length) {
    const label = paid.map((n) => PAID_SERVICE_NAMES[n] ?? n).join(", ");
    return { key: `paid-service:${paid.sort().join(",")}`, kind: "paid-service", title: `Use a paid service: ${label}`, detail: `${where}. ${label} bills you per use once the app runs with your key.` };
  }
  return null;
}

function newDependencies(path: string, before: string | undefined, after: string): { names: string[]; python: boolean } {
  const python = /requirements/.test(path);
  const old = manifestDeps(path, before);
  return { names: [...manifestDeps(path, after)].filter((d) => !old.has(d) && !known(d, python)), python };
}

/** Packages that are rare or missing on their registry. Unknown popularity (registry down) doesn't prompt. */
async function riskyPackages(names: string[], python: boolean, ctx: PermissionContext): Promise<{ name: string; downloads: number }[]> {
  if (!ctx.popularity || !names.length) return [];
  const checked = await Promise.all(names.slice(0, 10).map(async (name) => ({ name, downloads: await ctx.popularity!(name, python ? "pypi" : "npm") })));
  return checked.filter((c): c is { name: string; downloads: number } => c.downloads !== null && c.downloads < MIN_WEEKLY_DOWNLOADS);
}

function dependencyRequest(risky: { name: string; downloads: number }[], where: string): PermissionRequest {
  const names = risky.map((r) => r.name);
  const describe = risky.map((r) => (r.downloads === 0 ? `${r.name} (not found on the registry)` : `${r.name} (~${r.downloads.toLocaleString("en-US")} downloads/week)`)).join(", ");
  return {
    key: `dependency:${names.sort().join(",")}`,
    kind: "dependency",
    title: `Add ${names.length === 1 ? "an uncommon package" : `${names.length} uncommon packages`}: ${names.join(", ")}`,
    detail: `${where}: ${describe}. Rarely used or missing packages are a common way malicious code gets into projects, so check before allowing.`,
  };
}

/** The schema-defining lines of a file (comments and blank lines don't count as a change). */
function schemaLines(text: string): string {
  return text
    .split("\n")
    .map((l) => l.replace(/(\/\/|--|#).*$/, "").trim())
    .filter(Boolean)
    .join("\n");
}

function changedLineFraction(before: string, after: string): number {
  const a = before.split("\n");
  const b = new Set(after.split("\n"));
  const kept = a.filter((l) => b.has(l)).length;
  return 1 - kept / Math.max(1, a.length);
}

/** Packages named on an install command line (`npm install x y`, `pip install x`, `go get x`). */
function installedPackages(command: string): { names: string[]; python: boolean } {
  const m = command.match(/\b(?:npm\s+(?:install|i|add)|yarn\s+add|pnpm\s+add|pip3?\s+install|python3?\s+-m\s+pip\s+install)\s+([^;&|]+)/);
  if (!m) return { names: [], python: false };
  const python = /pip/.test(m[0]);
  const names = m[1]!
    .split(/\s+/)
    .filter((t) => t && !t.startsWith("-") && !/^(\.|\/|requirements)/.test(t))
    .map((t) => (python ? t.split(/[<>=!~\[]/)[0]! : t.replace(/(?<=.)@[^/]*$/, "")))
    .filter(Boolean);
  return { names, python };
}

/** The permission a tool call needs, or null when it can run without asking. */
export async function assessRisk(tool: string, input: Record<string, unknown>, ctx: PermissionContext): Promise<PermissionRequest | null> {
  if (tool === "delete_file") {
    const path = String(input.path ?? "");
    if (!(path in ctx.startFiles)) return null; // created in this task
    return { key: `delete:${path}`, kind: "delete", title: `Delete ${path}`, detail: `Codaq wants to delete ${path}, a file you already had. Earlier versions stay restorable from history.` };
  }

  // Renaming a schema or migration file the user already had: a database that already ran it may run
  // it again under the new name, or skip a later one (live, phased acceptance 2026-10-30: a later
  // phase renamed Phase 1's 001_foundation.sql to 0301_foundation.sql without asking).
  if (tool === "rename_file") {
    const from = String(input.from ?? "");
    const original = ctx.startFiles[from];
    if (original !== undefined && SCHEMA_FILE.test(from) && SCHEMA_CHANGE.test(original)) {
      const to = String(input.to ?? "");
      return { key: `schema:${from}`, kind: "schema-change", title: `Rename the database migration ${from} to ${to}`, detail: `${from} defines how your data is stored. A database that already applied it may apply it again under the new name, or run migrations in a different order. Code can be reverted from history; data changed by a migration can't.` };
    }
    return null;
  }

  if (tool === "write_file" || tool === "edit_file") {
    const path = String(input.path ?? "");
    const before = ctx.files[path];
    // The file as the tool would leave it (every edit of a multi-edit, with the same matching rules).
    let after = tool === "write_file" ? String(input.content ?? "") : before ?? "";
    if (tool === "edit_file" && before !== undefined) {
      const list = Array.isArray(input.edits) && input.edits.length ? (input.edits as { oldText?: unknown; newText?: unknown }[]) : [{ oldText: input.oldText, newText: input.newText }];
      for (const e of list) {
        const r = applyEdit(after, String(e.oldText ?? ""), String(e.newText ?? ""));
        if (r.ok) after = r.after;
      }
    }

    const money = moneyGate(addedDependencies(path, before, after), `Codaq wants to add to ${path}`);
    if (money) return money;
    const deps = newDependencies(path, before, after);
    const risky = await riskyPackages(deps.names, deps.python, ctx);
    if (risky.length) return dependencyRequest(risky, `Codaq wants to add to ${path}`);
    if (DESTRUCTIVE_SQL.test(after) && !DESTRUCTIVE_SQL.test(before ?? "") && /\.(sql|prisma|py|js|ts|mjs|cjs|go)$/.test(path)) {
      return { key: `sql:${path}`, kind: "destructive-data", title: `Write a data-destroying migration in ${path}`, detail: `${path} would contain a statement that deletes data (DROP / TRUNCATE / DELETE FROM). If it runs against a real database, that data is gone.` };
    }
    const original = ctx.startFiles[path];
    // A schema the user already had: changing it changes where their data lives.
    if (original !== undefined && SCHEMA_FILE.test(path) && SCHEMA_CHANGE.test(original) && after !== (before ?? "") && schemaLines(after) !== schemaLines(before ?? "")) {
      return { key: `schema:${path}`, kind: "schema-change", title: `Change the database schema in ${path}`, detail: `${path} defines how your data is stored. Changing it may need a migration, and existing data may have to be moved. Code can be reverted from history; data changed by a migration can't.` };
    }
    // A new migration for an app that already had a database schema.
    if (original === undefined && before === undefined && SCHEMA_FILE.test(path) && SCHEMA_CHANGE.test(after) && Object.entries(ctx.startFiles).some(([f, c]) => SCHEMA_FILE.test(f) && SCHEMA_CHANGE.test(c))) {
      return { key: `schema:${path}`, kind: "schema-change", title: `Change the database schema in ${path}`, detail: `${path} defines how your data is stored. Changing it may need a migration, and existing data may have to be moved. Code can be reverted from history; data changed by a migration can't.` };
    }
    if (tool === "write_file" && original !== undefined && before === original) {
      const lines = original.split("\n").length;
      if (lines >= REWRITE_MIN_LINES && changedLineFraction(original, after) >= REWRITE_CHANGED_FRACTION) {
        return { key: `rewrite:${path}`, kind: "rewrite", title: `Rewrite most of ${path}`, detail: `Codaq wants to replace most of ${path} (${lines} lines) in one go instead of editing it. Your current version stays restorable from history.` };
      }
    }
    return null;
  }

  if (tool === "run_command" || tool === "start_server") {
    const command = String(input.command ?? "");
    for (const [re, what] of DESTRUCTIVE_COMMAND) {
      if (re.test(command)) return { key: `command:${command.slice(0, 120)}`, kind: "destructive-command", title: `Run a command that may ${what}`, detail: `$ ${command.slice(0, 300)}` };
    }
    const { names, python } = installedPackages(command);
    const money = moneyGate(python ? [] : names, `$ ${command.slice(0, 200)}`);
    if (money) return money;
    const risky = await riskyPackages(names.filter((n) => !known(n, python)), python, ctx);
    if (risky.length) return dependencyRequest(risky, `$ ${command.slice(0, 200)}`);
  }
  return null;
}
