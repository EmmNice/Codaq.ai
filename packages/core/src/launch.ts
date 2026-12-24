/**
 * Go-live checklist: what has to be true before an app is ready for real users.
 *
 * Codaq must never tell a (often non-technical) owner that an app is "ready to publish" because one
 * edit built. This is the single source of truth for that question, used by the agent's status block,
 * the Build Board summary (the Publish button only appears when nothing blocks) and the Publish panel.
 *
 * Three kinds of items:
 * - required: Codaq checks it; any failure is a blocker ("not ready to go live").
 * - recommended: Codaq checks it; worth fixing, doesn't block.
 * - owner: only the owner can confirm it (real content, real payments, trying it themselves). Always
 *   listed, even when nothing blocks, so "ready" never means "nothing left for you to check".
 */
import { parsePhases, PHASED_SPEC } from "./phases.js";

export type LaunchStatus = "pass" | "fail" | "unknown";
export type LaunchLevel = "required" | "recommended" | "owner";

export interface LaunchItem {
  id: string;
  level: LaunchLevel;
  /** Plain words, for a non-technical owner. */
  label: string;
  status: LaunchStatus;
  /** What's wrong or what to do, in plain words (empty when it passes). */
  detail?: string;
}

/** The latest results of Codaq's automatic checks, for the version they ran on. */
export interface LaunchChecks {
  version?: number;
  build?: boolean;
  loads?: boolean;
  runtimeErrors?: number;
  mobileFits?: boolean;
  /** Visitor feature test: features that work, of those tested. */
  features?: { passed: number; total: number; failing?: string[] };
  server?: boolean;
}

export interface LaunchInput {
  files: Record<string, string>;
  /** The project's current version; checks from an older version count as not run. */
  version?: number;
  checks?: LaunchChecks | null;
  /** Critical + high security findings (Codaq's security gate). */
  securityBlocking?: number;
  /** Environment variables the code needs that aren't set yet. */
  missingEnv?: string[];
  /** A Codaq Database is attached, or DATABASE_URL is set. */
  database?: boolean;
}

export interface LaunchChecklist {
  /** No required item fails or is unverified. Owner items still apply. */
  ready: boolean;
  items: LaunchItem[];
  blockers: LaunchItem[];
  recommended: LaunchItem[];
  owner: LaunchItem[];
}

const SRC = /\.(jsx?|tsx?|html|vue|svelte|py|go|css)$/;
const isServerPath = (p: string) => /^(server|api|backend|functions)\//.test(p) || /(^|\/)(server|app|main)\.(py|go)$/.test(p);
const uiText = (files: Record<string, string>) =>
  Object.entries(files)
    .filter(([p]) => SRC.test(p) && !/(^|\/)(node_modules|dist|build|\.codaq)\//.test(p) && !/\.(test|spec)\./.test(p) && !isServerPath(p))
    .map(([p, c]) => [p, c] as const);
const anyFile = (files: Record<string, string>, re: RegExp) => Object.entries(files).some(([p, c]) => SRC.test(p) && re.test(c));

const PLACEHOLDER = /\blorem ipsum\b|\bTODO\b|\bFIXME\b|via\.placeholder\.com|placehold\.co|\b(your|my)[-_ ]?api[-_ ]?key\b|\b(000[- ]?000[- ]?0000|123[- ]?456[- ]?7890|\+234 ?0{3} ?0{3} ?0{4})\b|\b(john|jane)\.?doe@|\bAcme (Inc|Corp|Ltd)\b/i;
const DEMO_LOGIN = /\b(demo|test|admin)@[\w-]+\.(com|app|test|local|dev)\b[\s\S]{0,200}\b(password|pass|pwd)\b|\b(password|pass|pwd)\s*[:=]\s*["'`]((password|admin|demo|test|secret)\d*!?|\d{4,8})["'`]|\b(password123|admin123|demo123|letmein)\b/i;

function placeholderHits(files: Record<string, string>): string[] {
  const hits: string[] = [];
  for (const [p, c] of uiText(files)) if (PLACEHOLDER.test(c)) hits.push(p);
  return hits;
}

export function launchChecklist(input: LaunchInput): LaunchChecklist {
  const { files } = input;
  const paths = Object.keys(files);
  const web = "index.html" in files || paths.some((p) => /(^|\/)index\.html$/.test(p));
  const hasServer = paths.some(isServerPath);
  const fresh = input.checks && (input.checks.version === undefined || input.version === undefined || input.checks.version === input.version) ? input.checks : null;
  const items: LaunchItem[] = [];
  const add = (level: LaunchLevel, id: string, label: string, status: LaunchStatus, detail?: string) => items.push({ id, level, label, status, ...(detail && status !== "pass" ? { detail } : {}) });
  const notRun = "Codaq hasn't checked the latest version yet. Ask Codaq to check the app.";

  // Required: Codaq's own checks on the latest version.
  if (paths.length === 0) add("required", "files", "The app has been built", "fail", "There's nothing built yet.");
  add("required", "build", "The app builds without errors", fresh?.build === undefined ? "unknown" : fresh.build ? "pass" : "fail", fresh?.build === false ? "The latest version doesn't build." : notRun);
  if (web) {
    add("required", "loads", "It opens in a browser with no errors", fresh?.loads === undefined ? "unknown" : fresh.loads && !(fresh.runtimeErrors ?? 0) ? "pass" : "fail", fresh?.loads === false ? "The page comes up blank." : fresh?.runtimeErrors ? `It shows ${fresh.runtimeErrors} error${fresh.runtimeErrors === 1 ? "" : "s"} while running.` : notRun);
    add("required", "mobile", "It fits and works on a phone screen", fresh?.mobileFits === undefined ? "unknown" : fresh.mobileFits ? "pass" : "fail", fresh?.mobileFits === false ? "The phone layout is wider than the screen." : notRun);
    const f = fresh?.features;
    add(
      "required",
      "features",
      "Every feature works when used like a real visitor",
      !f || f.total === 0 ? "unknown" : f.passed === f.total ? "pass" : "fail",
      f && f.total > 0 ? `${f.total - f.passed} of ${f.total} features don't work yet${f.failing?.length ? `: ${f.failing.slice(0, 3).join(", ")}` : ""}.` : "Codaq hasn't tested the features like a visitor on the latest version yet.",
    );
  }
  if (hasServer) add("required", "server", "The server starts and its endpoints respond", fresh?.server === undefined ? "unknown" : fresh.server ? "pass" : "fail", fresh?.server === false ? "The server part fails its check." : notRun);
  if (input.securityBlocking !== undefined)
    add("required", "security", "No serious security problems", input.securityBlocking ? "fail" : "pass", `${input.securityBlocking} critical or high security finding${input.securityBlocking === 1 ? "" : "s"} to fix.`);
  if (input.missingEnv !== undefined)
    add("required", "env", "All keys and settings the app needs are set", input.missingEnv.length ? "fail" : "pass", `Not set yet: ${input.missingEnv.join(", ")}.`);

  const phases = parsePhases(files[PHASED_SPEC]);
  if (phases.length) {
    const left = phases.filter((p) => !p.done);
    add("required", "phases", "Every planned phase is built and tested", left.length ? "fail" : "pass", `${left.length} of ${phases.length} phases left: ${left.map((p) => p.title).slice(0, 3).join(", ")}.`);
  }
  const placeholders = placeholderHits(files);
  add("required", "placeholders", "No placeholder or sample content left", placeholders.length ? "fail" : "pass", `Sample text, fake contact details or TODOs remain (${placeholders.slice(0, 3).join(", ")}).`);
  const demo = anyFile(files, DEMO_LOGIN);
  add("required", "demo-login", "No demo accounts or built-in passwords", demo ? "fail" : "pass", "The app has a demo login or a password written into the code. Real users need real accounts.");

  const signIn = anyFile(files, /type=["']password["']|signInWith|verifyOtp|\/auth\/(login|otp|verify)/);
  if (signIn && !hasServer) add("required", "accounts", "Accounts are stored safely on a server", "fail", "Sign-in only happens in the browser, so anyone can get in and accounts aren't saved. It needs a server and database.");
  const storesData = hasServer && anyFile(files, /\b(INSERT INTO|CREATE TABLE|\.insert\(|\.create\(|db\.(run|prepare|query))\b/i);
  if (storesData) add("required", "database", "Data is saved in a real database", input.database ? "pass" : "unknown", "Attach a Codaq Database (or set DATABASE_URL) so data survives restarts and isn't lost.");
  const browserOnlyData = !hasServer && anyFile(files, /localStorage\.setItem/) && anyFile(files, /\b(order|booking|appointment|patient|customer|invoice|payment|message)s?\b/i);
  if (browserOnlyData) add("recommended", "shared-data", "Data is shared between users", "fail", "The data is saved only in each visitor's own browser. Other users (and you) won't see it.");

  // Recommended: polish that real users notice.
  if (web) {
    const html = files["index.html"] ?? Object.entries(files).find(([p]) => /(^|\/)index\.html$/.test(p))?.[1] ?? "";
    const title = html.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim() ?? "";
    add("recommended", "title", "The browser tab shows the app's real name", title && !/^(vite|react app|vite \+ react|document|untitled|my app)/i.test(title) ? "pass" : "fail", "Give the page a proper title.");
    add("recommended", "description", "A description for search engines and link previews", /<meta[^>]+name=["']description["']/i.test(html) ? "pass" : "fail", "Add a short description of the app.");
    add("recommended", "icon", "The app has its own icon", /rel=["'](icon|shortcut icon)["']/i.test(html) && !/vite\.svg/.test(html) ? "pass" : "fail", "Add an icon so the tab and home-screen shortcut look right.");
    const personal = anyFile(files, /type=["'](email|tel)["']|\b(phone|email) ?number\b|date of birth|address/i);
    if (personal) add("recommended", "privacy", "A privacy policy, since it collects personal details", paths.some((p) => /privacy/i.test(p)) || anyFile(files, /privacy policy/i) ? "pass" : "fail", "Add a privacy page saying what you collect and why.");
    const react = paths.some((p) => /\.(jsx|tsx)$/.test(p));
    if (react) add("recommended", "errors", "A friendly screen when something goes wrong", anyFile(files, /componentDidCatch|ErrorBoundary|errorElement/) ? "pass" : "fail", "Add an error screen so a crash doesn't leave a blank page.");
    const imgs = uiText(files).flatMap(([, c]) => c.match(/<img\b[^>]*>/gi) ?? []);
    if (imgs.length) add("recommended", "alt", "Images have descriptions for screen readers", imgs.every((t) => /\balt=/.test(t)) ? "pass" : "fail", "Some images have no description.");
  }

  // Owner: things only the owner can confirm. Always listed.
  add("owner", "try-it", "You tried the main tasks yourself on a phone and a computer", "unknown", "Sign up, do the main thing the app is for, and check the result.");
  add("owner", "content", "Names, prices, contact details and pictures are real and correct", "unknown");
  if (anyFile(files, /\b(paystack|flutterwave|stripe|PAYMENTS_MODE|checkout)\b/i))
    add("owner", "payments", "Payments are switched to live mode and a real small payment went through", "unknown", "Payments stay in test mode until you switch them to live with your provider's live keys.");
  if (anyFile(files, /\b(sendEmail|sendSms|whatsapp|nodemailer|resend|termii|twilio)\b/i))
    add("owner", "messages", "Emails or text messages reach real phones and inboxes", "unknown");
  if (signIn) add("owner", "roles", "The right people can see and change the right things (try each kind of user)", "unknown");

  const blockers = items.filter((i) => i.level === "required" && i.status !== "pass");
  return { ready: blockers.length === 0, items, blockers, recommended: items.filter((i) => i.level === "recommended" && i.status === "fail"), owner: items.filter((i) => i.level === "owner") };
}

/** The checklist as plain lines, for the agent's status block. */
export function launchChecklistText(c: LaunchChecklist): string {
  const line = (i: LaunchItem) => `  - [${i.status === "pass" ? "x" : i.status === "fail" ? "FAIL" : "not checked"}] ${i.label}${i.detail ? `: ${i.detail}` : ""}`;
  const passed = c.items.filter((i) => i.level !== "owner" && i.status === "pass").length;
  const total = c.items.filter((i) => i.level !== "owner").length;
  return [
    `- Go-live checklist: ${c.ready ? "READY as far as Codaq can check" : `NOT READY TO GO LIVE (${c.blockers.length} required item${c.blockers.length === 1 ? "" : "s"} open)`}; ${passed} of ${total} checks pass.`,
    "  Required (must all pass):",
    ...c.items.filter((i) => i.level === "required").map(line),
    "  Recommended:",
    ...c.items.filter((i) => i.level === "recommended").map(line),
    "  For the owner to confirm (Codaq can't check these):",
    ...c.owner.map(line),
  ].join("\n");
}

/** The rule the agent follows about going live. */
export const LAUNCH_RULES = `## Going live (mandatory)
- A change that builds is not a finished product. Only Codaq's go-live checklist (in the project status)
  decides whether the app is ready for real users. Many owners aren't technical and will believe you.
- Never say or suggest the app is ready to publish, go live, launch or ship, and never suggest
  publishing, unless the user asks AND the checklist says READY. Don't end replies with "you can now publish".
- When the user asks about going live (or wants to publish) and the checklist is NOT READY: say plainly
  that it isn't ready yet, list the open required items in everyday words, and offer to fix the ones you
  can. They can still publish a test version to share; call it a test version, not the live product.
- When it's READY: say Codaq's checks pass, and still list the "for the owner to confirm" items they must
  check themselves before real users rely on it.`;

const LAUNCH_CLAIM =
  /\b(ready (to|for) (be )?(publish|go(ing)? live|launch|ship|deploy|production|real users|the public)\w*|production[- ]ready|launch[- ]ready|(you can|you're free to|feel free to|go ahead and|now) (now )?(publish|go live|launch|ship|deploy)|(hit|click|tap|press) (the )?publish|publish (it|your app|the app) (now|whenever|when you're ready)|is (now )?live[- ]ready)\b/i;

/**
 * Drops sentences that call the app ready to go live or nudge the owner to publish. Used on the
 * model's reply when the go-live checklist isn't READY, so a non-technical owner isn't told to ship
 * an app that isn't ready.
 */
export function withoutLaunchClaims(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      if (!LAUNCH_CLAIM.test(line)) return line;
      const kept = line.split(/(?<=[.!?])\s+/).filter((s) => !LAUNCH_CLAIM.test(s));
      return kept.join(" ");
    })
    .filter((l, i, all) => l.trim() || (all[i - 1]?.trim() ?? "") !== "")
    .join("\n")
    .replace(/^\s*(?:[-*]|\d+\.)\s*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A one-line, plain status for the owner (Build Board summary, Publish panel). */
export function launchHeadline(c: LaunchChecklist): string {
  if (c.ready) return `Codaq's go-live checks pass. Before real users rely on it, check ${c.owner.length === 1 ? "one thing" : `${c.owner.length} things`} yourself.`;
  return `Not ready to go live yet: ${c.blockers.length} required item${c.blockers.length === 1 ? "" : "s"} open.`;
}
