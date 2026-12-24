/**
 * Phased building for large apps. A big request ("a whole clinic system") is split into phases
 * that each finish and pass their tests before the next starts. The plan and the project's memory
 * live in SPEC.md at the project root: the goal, the phase list with status, the database schema,
 * pages and routes, key decisions, and a log of what each finished phase built and how it tested.
 * The server re-reads SPEC.md at the start of every phase and ticks the phase only after its
 * checks pass, so progress never depends on chat history or on the model's own claims.
 */

export const PHASED_SPEC = "SPEC.md";
export const PHASED_ANNOUNCE = "This is a large project. I'll build it in phases, testing each one before moving on.";

export interface RequestSize {
  /** Features named in the request (deduplicated, lower case), auth-like ones included. */
  modules: string[];
  /** Rough file count a one-shot build would need. */
  estimatedFiles: number;
  large: boolean;
  reason: string;
}

/** Sign-in and roles belong to the foundation phase, not a phase of their own. */
const FOUNDATION = /^(auth(entication)?|log ?in|sign ?(in|up)|accounts?|users?|user accounts|(staff |user |admin )?roles?|permissions|staff roles|role-based access|admin( panel)?|settings|database|layout|navigation)$/i;
const NOT_MODULES = /^(it|them|a|an|the|this|that|more|everything|etc\.?|so on|nice|simple|good|modern|responsive|mobile|clean|beautiful|professional)$/i;
const SYSTEMISH = /\b(system|platform|portal|suite|erp|crm|hms|lms|management (app|software|tool)|software)\b/i;
const WHOLE = /\b(complete|whole|entire|full|end[- ]to[- ]end|all[- ]in[- ]one|comprehensive)\b/i;

/** "…with patients, appointments, billing, staff roles, and reports" → the listed features. */
export function listedFeatures(prompt: string): string[] {
  const p = prompt.replace(/\s+/g, " ").trim();
  const m = p.match(/\b(?:with|including|includes|that has|that have|featuring|covering|for managing|to manage|modules?:?|features?:?)\s+(.+)$/i);
  if (!m) return [];
  const tail = m[1]!.split(/[.;!?](?:\s|$)/)[0]!;
  return tail
    .split(/,|\band\b|\bplus\b|&|\//i)
    .map((s) => s.replace(/^(a|an|the|also|full|basic|simple|some)\s+/i, "").replace(/\b(pages?|section|module|feature|management|tracking|system)\b/gi, "").trim().toLowerCase())
    .filter((s) => s.length > 1 && s.split(" ").length <= 4 && !NOT_MODULES.test(s));
}

/**
 * Size check before building. Large: more than about four modules, or about fifteen files. Small
 * requests (a landing page, a store with a cart) build in one go as before.
 */
/**
 * Deep builds: products that are large even when the request names no features ("build me a
 * fintech app"), with the parts such a product needs.
 */
const BIG_PRODUCTS: { match: RegExp; modules: string[] }[] = [
  { match: /\b(fintech|bank(ing)?|wallets?|money transfer|remittance|lending|loan)\b/i, modules: ["wallet and balances", "transfers", "transaction history", "identity checks", "admin and fraud review"] },
  { match: /\bmarket ?place\b/i, modules: ["listings and search", "seller accounts", "cart and orders", "payments", "admin and moderation"] },
  { match: /\bschool (management )?(system|platform|portal|software|app)\b/i, modules: ["students and classes", "attendance", "results", "fees", "staff and parent accounts"] },
  { match: /\b(hospital|clinic) (management )?(system|platform|portal|software|app)\b/i, modules: ["patients", "appointments", "medical records", "billing", "staff accounts"] },
];
/** A marketing page about such a product is not the product. */
const JUST_A_PAGE = /\b(landing page|website|web ?site|home ?page|one[- ]page|portfolio|blog|flyer|poster|logo|pitch deck)\b/i;
const MAKE = /\b(build|create|make|develop|design)\b/i;

export function estimateSize(prompt: string, existingFiles = 0, opts: { deep?: boolean } = {}): RequestSize {
  const size = listedSize(prompt, existingFiles);
  if (!opts.deep || size.large || existingFiles >= 5 || !MAKE.test(prompt) || JUST_A_PAGE.test(prompt)) return size;
  const product = BIG_PRODUCTS.find((p) => p.match.test(prompt));
  if (!product) return size;
  const modules = [...new Set([...product.modules, ...size.modules])];
  const estimatedFiles = 4 + modules.length * 3;
  return { modules, estimatedFiles, large: true, reason: `a full product (${modules.join(", ")}), about ${estimatedFiles} files` };
}

function listedSize(prompt: string, existingFiles: number): RequestSize {
  const modules = [...new Set(listedFeatures(prompt))];
  const product = modules.filter((m) => !FOUNDATION.test(m)).length;
  const estimatedFiles = 4 + product * 3 + (modules.length - product) * 2 + (SYSTEMISH.test(prompt) ? 4 : 0);
  // Four listed items alone isn't large: "a kanban board with To do, Doing and Done columns, saved
  // in localStorage" or "a quiz with questions, a timer, a score and results" is one screen. Four
  // modules only count as large for a system (a CRM, a portal, a management app).
  const big = modules.length > 4 || (SYSTEMISH.test(prompt) && modules.length >= 4 && (WHOLE.test(prompt) || (estimatedFiles > 15 && product >= 4)));
  // An existing app getting one more feature is a change, not a new large project.
  const large = big && existingFiles < 40;
  return { modules, estimatedFiles, large, reason: large ? `${modules.length} features (${modules.join(", ")}), about ${estimatedFiles} files` : `${modules.length} feature(s)` };
}

export interface Phase {
  n: number;
  title: string;
  detail: string;
  done: boolean;
}

const PHASE_LINE = /^\s*[-*]\s+\[( |x|X)\]\s+(\d+)[.)]\s+(.+?)\s*$/;

function phasesSection(md: string): { start: number; end: number } | null {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => /^##\s+phases\b/i.test(l.trim()));
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^##\s+/.test(lines[i]!.trim())) {
    end = i;
    break;
  }
  return { start, end };
}

/** The phase list from SPEC.md's "## Phases" section (checkbox lines such as "- [ ] 2. Patients …"). */
export function parsePhases(md: string | undefined): Phase[] {
  if (!md) return [];
  const sec = phasesSection(md);
  if (!sec) return [];
  const out: Phase[] = [];
  for (const line of md.split("\n").slice(sec.start + 1, sec.end)) {
    const m = PHASE_LINE.exec(line);
    if (!m) continue;
    const [title, ...rest] = m[3]!.split(/\s+[—–-]\s+|:\s+/);
    out.push({ n: Number(m[2]), title: title!.replace(/\*\*/g, "").trim(), detail: rest.join(" — ").trim(), done: m[1]!.toLowerCase() === "x" });
  }
  return out;
}

export const phasesOf = (files: Record<string, string>): Phase[] => parsePhases(files[PHASED_SPEC]);
export const nextPhase = (phases: Phase[]): Phase | null => phases.find((p) => !p.done) ?? null;

/** Ticks phase `n` in SPEC.md (the server does this only after the phase's checks pass). */
export function markPhaseDone(md: string, n: number): string {
  const sec = phasesSection(md);
  if (!sec) return md;
  const lines = md.split("\n");
  for (let i = sec.start + 1; i < sec.end; i++) {
    const m = PHASE_LINE.exec(lines[i]!);
    if (m && Number(m[2]) === n) lines[i] = lines[i]!.replace(/\[( )\]/, "[x]");
  }
  return lines.join("\n");
}

/** Adds (or replaces) the "### Phase n" entry and its list under "## Phase log". */
export function logPhase(md: string, n: number, title: string, lines: string[]): string {
  const block = [`### Phase ${n} — ${title}`, ...lines.map((l) => `- ${l}`)].join("\n");
  let out = md.replace(new RegExp(`\\n### Phase ${n} —[^\\n]*\\n(?:- [^\\n]*\\n?)*`, "g"), "\n");
  if (!/^##\s+phase log\b/im.test(out)) out = `${out.trimEnd()}\n\n## Phase log\n`;
  return `${out.trimEnd()}\n\n${block}\n`;
}

/** "Phase 3 of 6 in progress. Phases 1-2 done." */
export function phaseStatus(phases: Phase[], running?: number): string {
  if (!phases.length) return "";
  const done = phases.filter((p) => p.done).map((p) => p.n);
  const total = phases.length;
  const doneText = !done.length ? "No phases done yet." : done.length === 1 ? `Phase ${done[0]} done.` : isRun(done) ? `Phases ${done[0]}-${done[done.length - 1]} done.` : `Phases ${done.join(", ")} done.`;
  if (done.length === total) return `All ${total} phases done.`;
  const cur = running ?? nextPhase(phases)?.n;
  return running ? `Phase ${cur} of ${total} in progress. ${doneText}` : `Next: Phase ${cur} of ${total}. ${doneText}`;
}
const isRun = (ns: number[]) => ns.every((n, i) => i === 0 || n === ns[i - 1]! + 1);

/**
 * A phase plan when the planner couldn't write one: foundation first (sign-in, roles, database,
 * layout), one phase per product feature, then polish and deploy.
 */
export function defaultPhases(size: RequestSize): { title: string; detail: string }[] {
  const auth = size.modules.filter((m) => FOUNDATION.test(m));
  const product = size.modules.filter((m) => !FOUNDATION.test(m));
  const cap = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());
  return [
    { title: "Foundation", detail: `sign-in${auth.length ? ` and ${auth.join(", ")}` : ""}, the database, the app layout and navigation` },
    ...product.map((m) => ({ title: cap(m), detail: `everything for ${m}: list, create, edit and delete, saved in the database` })),
    { title: "Polish and deploy", detail: "consistent design, empty and error states, mobile layout, final end-to-end check" },
  ];
}

/** A starting SPEC.md (the planner fills in the schema, routes and decisions). */
export function initialSpec(goal: string, phases: { title: string; detail: string }[]): string {
  return [
    `# SPEC`,
    ``,
    `## Goal`,
    goal.trim(),
    ``,
    `## Phases`,
    ...phases.map((p, i) => `- [ ] ${i + 1}. ${p.title} — ${p.detail}`),
    ``,
    `## Database schema`,
    `(to be designed in Phase 1)`,
    ``,
    `## Pages and routes`,
    `(to be designed in Phase 1)`,
    ``,
    `## Key decisions`,
    `- Built in phases; each phase is tested before the next starts.`,
    ``,
    `## Phase log`,
    ``,
  ].join("\n");
}

/** Typical cost of one phase (customer credit, µ$): used for the warning before a large build. */
// Measured: a 6-phase clinic system cost $5.53-$30.29 per phase, $96 in total.
export const PHASE_COST_MICRO = { low: 8_000_000, high: 20_000_000 } as const;
