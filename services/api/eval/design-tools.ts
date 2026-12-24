/**
 * Live acceptance: graphic design (create_graphic), premium images and image edits.
 *   STACK=CodaqDev npx tsx eval/design-tools.ts
 * One throwaway account on Scale; two agent tasks (about $1-2 of model and image cost).
 * Saves the finished design to $HOME/design-eval.png for a look.
 */
import { writeFileSync } from "node:fs";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 260)}`}`);
  if (!ok) fail.push(name);
};
const pngSize = (b: Buffer) => (b.subarray(0, 4).toString("hex") === "89504e47" ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : null);

const h = new Harness(STACK);
type Design = { url: string; name: string; format: string; width: number; height: number };
try {
  await h.setup(5_000_000);
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": "SCALE" } }));
  const pid = await h.createProject("Mama's Kitchen marketing");
  const bal0 = (await h.api("GET", "/me")).body.balanceMicro as number;

  const r = await h.generate(
    pid,
    "Design an Instagram post (square) for Mama's Kitchen: weekend sale, 20% off all jollof rice, this Saturday and Sunday only. Use one premium-quality generated photo of a plate of jollof rice as the main image, and put the text on top. Don't build an app.",
    { timeoutMs: 600_000 },
  );
  const done = r.done as { checks?: { designs?: Design[] }; chargedMicro?: number; message?: string } | undefined;
  check("the design task finishes", Boolean(done), r.error);
  const designs = done?.checks?.designs ?? [];
  check("the reply carries a design", designs.length >= 1, done?.checks ? Object.keys(done.checks) : null);
  const d = designs.at(-1);
  if (d) {
    check("it's an Instagram post at 1080×1080", d.width === 1080 && d.height === 1080 && /instagram/.test(d.format), d);
    // Sent like a browser on Codaq's site (the CDN answers CORS only when asked).
    const res = await fetch(d.url, { headers: { Origin: h.out.SiteUrl ?? "https://getcodaq.com" } });
    const bytes = Buffer.from(await res.arrayBuffer());
    const size = pngSize(bytes);
    check("the PNG downloads from Codaq's CDN at that exact size", res.ok && size?.width === 1080 && size?.height === 1080, { status: res.status, size, cors: res.headers.get("access-control-allow-origin") });
    check("the CDN allows the browser download (CORS)", res.headers.get("access-control-allow-origin") === "*");
    writeFileSync(`${process.env.HOME ?? "."}/design-eval.png`, bytes);
  }
  const project = await h.api("GET", `/projects/${pid}`);
  const source = Object.entries(project.body.files ?? {}).find(([p]) => p.startsWith("designs/") && p.endsWith(".html"));
  check("the design's source is saved in designs/", Boolean(source), Object.keys(project.body.files ?? {}));
  check("the source has the real text (spelled right)", Boolean(source && /20%/.test(String(source[1])) && /jollof/i.test(String(source[1])) && /Mama/i.test(String(source[1]))));
  const gens = await h.api("GET", `/projects/${pid}/generations`);
  const g = (gens.body.generations ?? []).at(-1);
  check("the saved conversation keeps the design (reload shows it)", (g?.checks?.designs ?? []).length >= 1);
  const bal1 = (await h.api("GET", "/me")).body.balanceMicro as number;
  check("the task was charged (images + AI)", bal1 < bal0 && (done?.chargedMicro ?? 0) > 0, { charged: done?.chargedMicro, bal0, bal1 });
  check("the reply doesn't name internal tools", !/create_graphic|generate_image|edit_image/.test(done?.message ?? ""), done?.message?.slice(0, 200));

  // Editing: remove the background of an image Codaq made.
  const edit = await h.generate(
    pid,
    "Generate one standard-quality photo of a single red sneaker on a plain white background, then remove its background so I have a transparent cut-out. Tell me when it's ready. Don't build an app.",
    { timeoutMs: 400_000 },
  );
  const msg = String((edit.done as { message?: string } | undefined)?.message ?? "");
  check("the edit task finishes", Boolean(edit.done), edit.error);
  const gens2 = await h.api("GET", `/projects/${pid}/generations`);
  const last = (gens2.body.generations ?? []).at(-1) as { steps?: unknown[] } | undefined;
  const steps = (last?.steps ?? []).map((s) => (typeof s === "string" ? s : JSON.stringify(s)));
  check("it generated an image and edited it", steps.some((s) => /Creating an image|generate image/i.test(s)) && steps.some((s) => /Editing an image|edit image/i.test(s)), { steps: steps.slice(0, 14), msg: msg.slice(0, 160) });
} finally {
  await h.teardown();
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);
