/**
 * Production-readiness test with one large, realistic build: a full-stack clinic app with roles,
 * a database and several screens, run the way a customer would (Autonomous, then "Continue" when a
 * task stops unfinished). Then it is inspected independently:
 *   - the platform's own checks (build, browser, feature test) and what the task cost and took;
 *   - every route opened in a headless browser (errors, dead buttons, overflow) and screenshotted;
 *   - static checks on the code (placeholders, debug logs, giant files, missing dependencies,
 *     links to routes that don't exist, API calls the server doesn't serve);
 *   - the backend started in a real container and called;
 *   - an independent reviewer model grading the screenshots and the code.
 * Report: eval/results/big-build/<stack>-<time>.md (+ .json).
 *
 *   STACK=CodaqLab npx tsx eval/big-build-live.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { BedrockRuntimeClient, ConverseCommand, type ContentBlock } from "@aws-sdk/client-bedrock-runtime";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { Harness } from "./harness.js";
import { artifact } from "./artifacts.js";
import { deadLinks, unservedApiCalls } from "../src/agent/consistency.js";

const STACK = process.env.STACK ?? "CodaqLab";
const FN_PREFIX = `codaq-${STACK.replace(/^Codaq/, "").toLowerCase()}-`;
const REVIEW_MODEL = "us.anthropic.claude-sonnet-4-6";
const MAX_CONTINUES = Number(process.env.MAX_CONTINUES ?? 3);
const lambda = new LambdaClient({});
const bedrock = new BedrockRuntimeClient({});

export const BRIEF = `Build a complete clinic management web app for "Harbour Health Clinic" in Lekki, Lagos.

Who uses it and what they need:
- Patients: book an appointment online (choose a service, a doctor, a date and a free 30-minute slot between 9am and 5pm, Monday to Saturday), get a booking reference, and look up or cancel their booking with that reference and their phone number.
- Reception: a dashboard of today's appointments as a queue, check patients in, mark them as seen or no-show, and add walk-in patients.
- Doctors: their schedule for today and the week, and short visit notes saved on each appointment.
- Admin: manage doctors (name, specialty, working days), services (name, duration, price in naira) and see simple stats (appointments per day this week, no-show rate).

Technical requirements:
- React front end with a sign-in for staff (reception, doctor, admin roles; each sees only their screens) and public pages for patients.
- Node/Express API with a real database (use the managed Postgres database), input validation and correct status codes, double-booking prevented on the server.
- Seed realistic demo data: 4 doctors, 6 services, a week of appointments.
- Responsive and accessible; Nigerian phone numbers (+234) and naira prices.
- A README with how to run it and the demo staff logins.`;

const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 400)}`}`);
  if (!ok) fail.push(n);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Files = Record<string, string>;
type Shot = { route: string; rendered: boolean; pageErrors: string[]; consoleErrors: string[]; failedRequests: string[]; brokenImages: string[]; overflow: number; deadButtons: string[]; text: string; screenshot?: string };

async function browser(files: Files, route: string, viewport = { width: 1280, height: 800 }): Promise<Shot> {
  const actions = route === "/" ? [] : [{ type: "route", path: route }];
  const res = await lambda.send(new InvokeCommand({ FunctionName: `${FN_PREFIX}browser-check`, Payload: Buffer.from(JSON.stringify({ files, viewport, screenshot: true, audit: true, waitMs: 2500, actions })) }));
  const r = JSON.parse(Buffer.from(res.Payload ?? []).toString()) as Record<string, any>;
  return {
    route,
    rendered: Boolean(r.rendered),
    pageErrors: r.pageErrors ?? [],
    consoleErrors: r.consoleErrors ?? [],
    failedRequests: r.failedRequests ?? [],
    brokenImages: r.brokenImages ?? [],
    overflow: r.horizontalOverflowPx ?? 0,
    deadButtons: r.audit?.deadButtons ?? [],
    text: String(r.text ?? "").slice(0, 600),
    screenshot: r.screenshot,
  };
}

/** Static checks a reviewer would make in the first ten minutes. */
export function staticReview(files: Files) {
  const src = Object.entries(files).filter(([p]) => /\.(jsx?|tsx?|mjs|cjs)$/.test(p) && !/(^|\/)(node_modules|dist)\//.test(p));
  const lines = (s: string) => s.split("\n").length;
  const placeholders = src.flatMap(([p, c]) => [...c.matchAll(/lorem ipsum|\bTODO\b|\bFIXME\b|coming soon|not implemented|\/\/ \.\.\.|rest of (the )?(code|component)|implement (this|later)/gi)].map((m) => `${p}: ${m[0]}`)).slice(0, 30);
  const debugLogs = src.filter(([p]) => !/^(server|api|backend)\//.test(p)).flatMap(([p, c]) => (c.match(/console\.log\(/g) ?? []).map(() => p));
  const giant = src.filter(([, c]) => lines(c) > 450).map(([p, c]) => `${p} (${lines(c)} lines)`);
  const routes = new Set(src.flatMap(([, c]) => [...c.matchAll(/<Route\s+[^>]*path=["']([^"']+)["']/g)].map((m) => m[1]!)));
  const links = new Set(src.flatMap(([, c]) => [...c.matchAll(/(?:to|href)=["'](\/[a-z0-9/_-]*)["']/gi), ...c.matchAll(/navigate\(\s*["'](\/[a-z0-9/_-]*)["']/gi)].map((m) => m[1]!)));
  const routeRe = [...routes].map((r) => new RegExp(`^${r.replace(/:[^/]+/g, "[^/]+").replace(/\*$/, ".*")}$`));
  const deadLinksLocal = [...links].filter((l) => l !== "/" && !routeRe.some((re) => re.test(l)) && !/^\/api\//.test(l));
  const server = Object.entries(files).filter(([p]) => /^(server|api|backend)\//.test(p)).map(([, c]) => c).join("\n");
  const endpoints = [...server.matchAll(/\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/g)].map((m) => `${m[1]!.toUpperCase()} ${m[2]}`);
  const mounts = [...server.matchAll(/app\.use\(\s*["'`]([^"'`]+)["'`]\s*,\s*(\w+)/g)].map((m) => m[1]!);
  const served = (path: string) => endpoints.some((e) => {
    const p = e.split(" ")[1]!;
    const full = [p, ...mounts.map((m) => `${m}${p === "/" ? "" : p}`)];
    return full.some((f) => new RegExp(`^${f.replace(/:[^/]+/g, "[^/]+")}$`).test(path));
  });
  // `/api/bookings/${code}` → "/api/bookings/:p"; a :param segment matches any served segment.
  const calls = [...new Set(src.filter(([p]) => !/^(server|api|backend)\//.test(p)).flatMap(([, c]) => [...c.matchAll(/["'`](\/api\/[^"'`?\s]*)/g)].map((m) => m[1]!.replace(/\$\{[^}]*\}/g, ":p").replace(/\/$/, ""))))].filter((c) => !c.endsWith("/:p:p"));
  const segMatch = (call: string, route: string) => {
    const a = call.split("/");
    const b = route.split("/");
    return a.length === b.length && a.every((s, i) => s === b[i] || s.startsWith(":") || b[i]!.startsWith(":"));
  };
  const routesFull = endpoints.flatMap((e) => {
    const p = e.split(" ")[1]!;
    return [p, ...mounts.map((m) => `${m}${p === "/" ? "" : p}`)];
  });
  const unservedCalls = calls.filter((c) => !served(c) && !routesFull.some((r) => segMatch(c, r)) && !routesFull.some((r) => r.startsWith(`${c}/`)));
  let missingDeps: string[] = [];
  for (const pkgPath of Object.keys(files).filter((p) => /(^|\/)package\.json$/.test(p))) {
    const dir = pkgPath.replace(/package\.json$/, "");
    let deps: Record<string, string> = {};
    try {
      const j = JSON.parse(files[pkgPath]!);
      deps = { ...(j.dependencies ?? {}), ...(j.devDependencies ?? {}) };
    } catch {
      missingDeps.push(`${pkgPath}: invalid JSON`);
      continue;
    }
    const owned = src.filter(([p]) => p.startsWith(dir) && !Object.keys(files).some((q) => q !== pkgPath && /(^|\/)package\.json$/.test(q) && q.length > pkgPath.length && p.startsWith(q.replace(/package\.json$/, ""))));
    const imported = new Set(owned.flatMap(([, c]) => [...c.matchAll(/(?:\bfrom\s*|\brequire\(\s*|\bimport\(\s*)["'](@?[a-z0-9][\w.-]*(?:\/[\w.-]+)*)["']/gi)].map((m) => (m[1]!.startsWith("@") ? m[1]!.split("/").slice(0, 2).join("/") : m[1]!.split("/")[0]!))));
    const builtin = /^(node:|fs$|path$|crypto$|http$|https$|url$|os$|util$|events$|stream$|child_process$|react$|react-dom$)/;
    missingDeps.push(...[...imported].filter((n) => !deps[n] && !builtin.test(n)).map((n) => `${pkgPath}: ${n}`));
  }
  missingDeps = [...new Set(missingDeps)];
  return {
    files: Object.keys(files).length,
    sourceFiles: src.length,
    sourceLines: src.reduce((s, [, c]) => s + lines(c), 0),
    placeholders,
    debugLogs: [...new Set(debugLogs)],
    giant,
    routes: [...routes],
    deadLinks: deadLinks(files),
    endpoints: endpoints.slice(0, 60),
    // Same checks the platform runs (agent/consistency.ts), so the two can't disagree.
    unservedCalls: unservedApiCalls(files),
    missingDeps,
    hasReadme: Object.keys(files).some((p) => /^readme\.md$/i.test(p)),
    hasSeed: Object.keys(files).some((p) => /seed/i.test(p)),
    hasMigrations: Object.keys(files).some((p) => /migrat|schema\.sql|\.sql$/i.test(p)),
  };
}

const REVIEW = `You are a senior staff engineer reviewing an AI-built full-stack app before a client launch.
You get the brief, the file tree, key source files, static-check results and screenshots of the main screens.
The screenshots are taken signed out: staff pages showing the staff sign-in is correct behaviour, not a bug. Judge staff features from the code.
Be concrete and strict. Score 1-10 (10 = you'd ship it to a paying client today):
- completeness: every requirement in the brief is really implemented end to end (not stubbed)
- correctness: logic, data flow, auth/roles, validation, double-booking prevention actually work
- structure: sensible files and components, no duplication, readable names
- ui: screens look professional, consistent and usable (from the screenshots)
- production: error handling, security, config, README, seed data
Reply ONLY with JSON: {"completeness":n,"correctness":n,"structure":n,"ui":n,"production":n,"blockers":["…"],"sloppy":["concrete sloppy things with file names"],"verdict":"one sentence"}`;

async function review(files: Files, stat: ReturnType<typeof staticReview>, shots: Shot[]) {
  const tree = Object.keys(files).sort().join("\n");
  const key = Object.entries(files)
    .filter(([p]) => /\.(jsx?|tsx?|sql)$/.test(p) && !/components\/ui\//.test(p))
    .sort(([a], [b]) => (/(server|api)\/(index|app|routes)/.test(a) ? -1 : 0) - (/(server|api)\/(index|app|routes)/.test(b) ? -1 : 0))
    .map(([p, c]) => `--- ${p}\n${c.slice(0, 5000)}`)
    .join("\n\n")
    .slice(0, 90_000);
  const img = (b64: string): ContentBlock => ({ image: { format: "png", source: { bytes: Buffer.from(b64, "base64") } } }) as ContentBlock;
  const res = await bedrock.send(
    new ConverseCommand({
      modelId: REVIEW_MODEL,
      system: [{ text: REVIEW }],
      messages: [
        {
          role: "user",
          content: [
            { text: `Brief:\n${BRIEF}\n\nFile tree:\n${tree}\n\nStatic checks:\n${JSON.stringify(stat, null, 1).slice(0, 6000)}\n\nKey files:\n${key}` },
            ...shots.filter((s) => s.screenshot).slice(0, 6).flatMap((s) => [{ text: `Screenshot of ${s.route}:` } as ContentBlock, img(s.screenshot!)]),
            { text: "Return the JSON." },
          ],
        },
      ],
      inferenceConfig: { maxTokens: 1500, temperature: 0 },
    }),
  );
  const text = (res.output?.message?.content ?? []).map((b) => ("text" in b ? b.text : "")).join("");
  return JSON.parse(text.match(/\{[\s\S]*\}/)![0]) as Record<string, any>;
}

/*
 * A big build takes longer than one shell session can wait, so the script runs in steps and keeps
 * its state in eval/results/artifacts/big-build/state.json. Run it again until it prints a report:
 * each run starts the build, waits for it (up to 25 minutes), sends "Continue" when a task stopped
 * unfinished, or, once the build is done, inspects it and writes the report.
 */
import { existsSync, readFileSync } from "node:fs";
import type { HarnessSnapshot } from "./harness.js";

interface State { snap: HarnessSnapshot; pid: string; startedAt: number; continues: number; turns: Record<string, unknown>[] }
const STATE = artifact("big-build", `state-${STACK}.json`);
const h = new Harness(STACK);
const saveState = (st: State) => writeFileSync(STATE, JSON.stringify(st, null, 1));
const send = async (pid: string, prompt: string) => {
  // The task keeps running on the server if this wait ends first; the next step picks it up.
  await h.generate(pid, prompt, { timeoutMs: 20 * 60_000, extra: { autonomy: "auto" } }).catch((e) => console.log("still running:", String((e as Error).message).slice(0, 80)));
};
const idle = async (pid: string, maxMs: number) => {
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    if (!(await h.api("GET", `/projects/${pid}`)).body.active) return true;
    await sleep(15_000);
  }
  return false;
};

let st: State | null = existsSync(STATE) ? (JSON.parse(readFileSync(STATE, "utf8")) as State) : null;
if (!st) {
  await h.setup(300_000_000); // a customer with enough credit for a big build (a $60 account ran out mid-build)
  const pid = await h.createProject("Harbour Health Clinic");
  st = { snap: h.snapshot(), pid, startedAt: Date.now(), continues: 0, turns: [] };
  saveState(st);
  console.log("started build in project", pid);
  await send(pid, BRIEF);
  await idle(pid, 4 * 60_000);
  console.log("STEP DONE: run again to keep waiting / continue / report");
  process.exit(0);
}
await h.resume(st.snap);
const pid = st.pid;
if (!(await idle(pid, 22 * 60_000))) {
  console.log("STEP DONE: still building; run again");
  process.exit(0);
}
{
  const gens = await h.generations(pid);
  const g = gens.at(-1) ?? {};
  const unfinished = /ask Codaq to continue|reached its|ran out of time|ran into a problem/i.test(String(g.message ?? ""));
  st.turns.push({ after: st.continues === 0 ? "brief" : `continue ${st.continues}`, tasks: gens.length, stopped: g.stopped, unfinished, chargedMicro: gens.reduce((a, x) => a + (x.chargedMicro ?? 0), 0), minutes: Math.round((Date.now() - st.startedAt) / 60_000), build: g.checks?.build?.status, verification: g.checks?.verification?.ok, featureTest: g.checks?.featureTest?.results?.map((x: any) => `${x.works ? "ok" : "BROKEN"} ${x.feature}`), message: String(g.message ?? "").slice(0, 1500) });
  console.log("turn:", JSON.stringify(st.turns.at(-1)).slice(0, 900));
  if (unfinished && st.continues < MAX_CONTINUES) {
    st.continues++;
    saveState(st);
    await send(pid, "Continue");
    await idle(pid, 2 * 60_000);
    console.log("STEP DONE: sent Continue; run again");
    process.exit(0);
  }
  saveState(st);
}
const report: Record<string, any> = { stack: STACK, brief: BRIEF, projectId: pid, turns: st.turns };
try {
  const started = st.startedAt;
  report.totalMinutes = Math.round((Date.now() - started) / 60_000);
  const gens = await h.generations(pid);
  report.totalChargedUsd = gens.reduce((s, x) => s + (x.chargedMicro ?? 0), 0) / 1e6;
  const files = (await h.project(pid)).files;

  // Static review.
  const stat = staticReview(files);
  report.static = stat;
  console.log("static:", JSON.stringify(stat).slice(0, 1500));

  // Every route in a browser (desktop), plus the home page on a phone.
  const routes = ["/", ...stat.routes.filter((r) => r !== "/" && !r.includes(":") && !r.includes("*"))].slice(0, 10);
  const shots: Shot[] = [];
  for (const route of routes) shots.push(await browser(files, route).catch((e) => ({ route, rendered: false, pageErrors: [`browser check failed: ${(e as Error).message}`], consoleErrors: [], failedRequests: [], brokenImages: [], overflow: 0, deadButtons: [], text: "" })));
  shots.push({ ...(await browser(files, "/", { width: 390, height: 844 })), route: "/ (mobile)" });
  mkdirSync(artifact("big-build", "x").replace(/x$/, ""), { recursive: true });
  for (const s of shots) if (s.screenshot) writeFileSync(artifact("big-build", `${s.route.replace(/[^a-z0-9]+/gi, "_") || "home"}.png`), Buffer.from(s.screenshot, "base64"));
  report.routes = shots.map(({ screenshot: _s, ...rest }) => rest);

  // Backend in a real container.
  const healthPath = stat.endpoints.find((e) => /^GET \/(api\/)?health/.test(e))?.split(" ")[1] ?? "/health";
  const health = await h.runBackend(pid, healthPath).catch((e) => ({ ok: false, body: "", logs: [], error: String(e) }));
  const apiGet = stat.endpoints.find((e) => /^GET \/api\/(services|doctors)/.test(e))?.split(" ")[1];
  const listed = apiGet ? await h.runBackend(pid, apiGet).catch((e) => ({ ok: false, body: "", logs: [], error: String(e) })) : null;
  report.backend = { health: { ok: health.ok, body: health.body.slice(0, 200), error: (health as any).error, logs: health.logs.slice(-15) }, list: listed ? { path: apiGet, ok: listed.ok, body: listed.body.slice(0, 300) } : null };

  // Independent review.
  report.review = await review(files, stat, shots).catch((e) => ({ error: (e as Error).message }));
  console.log("review:", JSON.stringify(report.review).slice(0, 2500));

  // Pass bar for "production-ready".
  const last = report.turns.at(-1) as Record<string, any>;
  check("finished (not stopped unfinished)", !last.unfinished, last.message.slice(0, 200));
  check("build passes", last.build === "passed", last.build);
  check("every route renders without runtime errors", shots.every((s) => s.rendered && !s.pageErrors.length), shots.filter((s) => !s.rendered || s.pageErrors.length).map((s) => ({ route: s.route, err: s.pageErrors[0] })));
  check("no dead buttons", shots.every((s) => !s.deadButtons.length), shots.flatMap((s) => s.deadButtons.map((b) => `${s.route}: ${b}`)).slice(0, 10));
  check("no placeholders or stubs", stat.placeholders.length === 0, stat.placeholders);
  check("no links to missing routes", stat.deadLinks.length === 0, stat.deadLinks);
  check("front end only calls endpoints the server has", stat.unservedCalls.length === 0, stat.unservedCalls);
  check("no missing dependencies", stat.missingDeps.length === 0, stat.missingDeps);
  check("README, seed data and a schema", stat.hasReadme && stat.hasSeed && stat.hasMigrations, { readme: stat.hasReadme, seed: stat.hasSeed, schema: stat.hasMigrations });
  check("backend starts and answers /health", health.ok, report.backend.health);
  const rv = report.review as Record<string, number>;
  const min = Math.min(rv.completeness ?? 0, rv.correctness ?? 0, rv.structure ?? 0, rv.ui ?? 0, rv.production ?? 0);
  check("independent review: every score ≥ 7", min >= 7, report.review);
} catch (e) {
  check("no unexpected error", false, (e as Error).stack);
} finally {
  report.failed = fail;
  const dir = new URL("./results/big-build/", import.meta.url).pathname;
  mkdirSync(dir, { recursive: true });
  const name = `${STACK}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  writeFileSync(`${dir}${name}.json`, JSON.stringify(report, null, 2));
  console.log(`report: eval/results/big-build/${name}.json`);
  await h.teardown().catch(() => undefined);
  if (existsSync(STATE)) (await import("node:fs")).rmSync(STATE);
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
