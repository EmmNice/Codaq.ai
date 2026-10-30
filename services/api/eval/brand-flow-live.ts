/**
 * Live: website → pitch deck → launch graphics in one project, on a deployed stage, through the
 * real worker (agent, tools, checks, billing). One turn per run, so each fits in one sitting:
 *   STACK=CodaqDev STEP=1 npx tsx eval/brand-flow-live.ts   (then STEP=2, STEP=3; STEP=3 tears down)
 * About $3-6 of AI on a Scale test account. Renders go to $OUT for a look.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { Harness, type HarnessSnapshot } from "./harness.js";
import { artifactDir } from "./artifacts.js";

const STACK = process.env.STACK ?? "CodaqDev";
const STEP = Number(process.env.STEP ?? 1);
const OUT = process.env.OUT ?? artifactDir("brand-live");
const STATE = `${OUT}/state.json`;
mkdirSync(OUT, { recursive: true });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const h = new Harness(STACK);
let fail = 0;
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 300)}`}`);
  if (!ok) fail++;
};
type State = { snap: HarnessSnapshot; pid: string; siteFiles: string[]; colors: string[]; charged: number };
const PROMPTS = ["Build a website for my coffee brand.", "Turn this into a pitch deck.", "Now create launch graphics in the same style."];

let st: State;
if (STEP === 1) {
  await h.setup(15_000_000);
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": "SCALE" } }));
  st = { snap: h.snapshot(), pid: await h.createProject("Coffee brand"), siteFiles: [], colors: [], charged: 0 };
} else {
  if (!existsSync(STATE)) throw new Error("Run STEP=1 first.");
  st = JSON.parse(readFileSync(STATE, "utf8")) as State;
  await h.resume(st.snap);
}

try {
  const before = (await h.project(st.pid)).files;
  const r = await h.generate(st.pid, PROMPTS[STEP - 1]!, { timeoutMs: 1_500_000 });
  const done = r.done as { message?: string; chargedMicro?: number; intent?: string; checks?: { designs?: { url: string; format: string; width: number; height: number; name: string }[]; build?: { status?: string } } } | undefined;
  check(`turn ${STEP} finished`, Boolean(done), r.error);
  check(`turn ${STEP} went to the building agent`, ["build", "change"].includes(String(done?.intent)), done?.intent);
  st.charged += done?.chargedMicro ?? 0;
  console.log(`   model ${r.model}, charged $${((done?.chargedMicro ?? 0) / 1e6).toFixed(2)}, ${Math.round(r.latencyMs / 1000)}s`);
  console.log(`   reply: ${String(done?.message ?? "").replace(/\n+/g, " / ").slice(0, 600)}`);
  const files = (await h.project(st.pid)).files;
  writeFileSync(`${OUT}/t${STEP}-files.json`, JSON.stringify(files, null, 1));
  const kit = files["src/brand/brand.json"] ? (JSON.parse(files["src/brand/brand.json"]) as { name?: string; colors?: Record<string, string>; fonts?: Record<string, string> }) : null;

  if (STEP === 1) {
    check("the site builds", done?.checks?.build?.status === "passed", done?.checks?.build);
    check("a brand kit was saved (name, colours, fonts)", Boolean(kit?.name && Object.keys(kit.colors ?? {}).length >= 2 && (kit.fonts?.display || kit.fonts?.body)), kit);
    st.siteFiles = Object.keys(files).filter((p) => p.startsWith("src/") && !p.startsWith("src/brand/"));
    st.colors = Object.values(kit?.colors ?? {}).map((c) => c.toLowerCase());
  }
  if (STEP === 2) {
    const deck = Object.keys(files).find((p) => /deck|pitch|slides/i.test(p) && /\.(jsx|tsx)$/.test(p));
    const src = deck ? files[deck]! : "";
    check("a deck page was added", Boolean(deck), Object.keys(files).filter((p) => p.startsWith("src/pages")));
    check("the website's files are all still there", st.siteFiles.every((p) => files[p] !== undefined), st.siteFiles.filter((p) => files[p] === undefined));
    check("the deck is in the app's routes and linked from the site", /deck/i.test(files["src/App.jsx"] ?? "") && Object.entries(files).some(([p, c]) => p !== deck && /#\/deck|to=["']\/deck/.test(c)));
    check("the deck uses the brand (colours, fonts or the shared theme)", st.colors.some((c) => src.toLowerCase().includes(c)) || /var\(--|brand|theme/i.test(src));
    check("the deck can be saved as PDF", /window\.print\(\)/.test(src) && Object.values(files).some((c) => /@page/.test(c)));
    check("the brand kit is unchanged", files["src/brand/brand.json"] === before["src/brand/brand.json"]);
    check("the build still passes", done?.checks?.build?.status === "passed", done?.checks?.build);
  }
  if (STEP === 3) {
    const designs = done?.checks?.designs ?? [];
    const formats = [...new Set(designs.map((d) => d.format))];
    check("a set of launch graphics (3+ formats)", designs.length >= 3 && formats.length >= 3, designs.map((d) => `${d.format} ${d.width}x${d.height}`));
    for (const d of designs) {
      const res = await fetch(d.url, { headers: { Origin: "https://getcodaq.com" } });
      if (res.ok) writeFileSync(`${OUT}/t3-${d.name.replace(/[^\w-]+/g, "-")}.png`, Buffer.from(await res.arrayBuffer()));
    }
    const sources = Object.entries(files).filter(([p]) => p.startsWith("designs/") && p.endsWith(".html"));
    check("every design uses the brand's colours or fonts", sources.length > 0 && sources.every(([, c]) => st.colors.some((x) => c.toLowerCase().includes(x)) || /--brand-|--font-/.test(c)), sources.map(([p]) => p));
    check("the website and deck weren't touched", Object.keys(before).filter((p) => !p.startsWith("designs/")).every((p) => files[p] === before[p]));
    console.log(`\nTotal charged across the three turns: $${(st.charged / 1e6).toFixed(2)}`);
  }
  writeFileSync(STATE, JSON.stringify({ ...st, snap: h.snapshot() }));
} finally {
  if (STEP === 3) await h.teardown();
}
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
