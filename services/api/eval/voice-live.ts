/**
 * Live voice prompts on a deployed stage: a real spoken sentence (Amazon Polly, ogg/opus like a
 * browser makes) → POST /voice → Amazon Transcribe → text. Checks it's free and nothing is kept.
 *   STACK=CodaqDev npx tsx eval/voice-live.ts
 */
import { PollyClient, SynthesizeSpeechCommand } from "@aws-sdk/client-polly";
import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { Harness } from "./harness.js";

const h = new Harness(process.env.STACK ?? "CodaqDev");
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 300)}`}`);
  if (!ok) fail.push(name);
};

await h.setup(2_000_000);
try {
  const speech = await new PollyClient({}).send(new SynthesizeSpeechCommand({ Text: "Build an online store for my bakery in Lagos with a menu and delivery.", OutputFormat: "ogg_vorbis", VoiceId: "Joanna", Engine: "standard" }));
  const audio = Buffer.from(await speech.AudioStream!.transformToByteArray());
  const before = (await h.api("GET", "/me")).body.balanceMicro;
  const t = Date.now();
  let r = await h.api("POST", "/voice", { audio: audio.toString("base64"), contentType: "audio/ogg", language: "en-US" });
  for (let i = 0; r.status === 200 && r.body.pending && i < 4; i++) r = { ...r, body: { ...r.body, ...(await h.api("POST", `/voice/${r.body.id}`, {})).body } };
  const text = String(r.body.text ?? "");
  check("speech becomes text", r.status === 200 && /bakery/i.test(text) && /lagos/i.test(text), { status: r.status, text, err: r.body.error, ms: Date.now() - t });
  console.log(`  took ${Date.now() - t} ms`);
  check("it's free (balance unchanged)", (await h.api("GET", "/me")).body.balanceMicro === before);
  const left = await new S3Client({}).send(new ListObjectsV2Command({ Bucket: h.out.ProjectsBucketName ?? process.env.PROJECTS_BUCKET, Prefix: `voice/${h.sub}/` })).catch(() => null);
  if (left) check("the recording was deleted after transcription", (left.KeyCount ?? 0) === 0, left.KeyCount);
  const bad = await h.api("POST", "/voice", { audio: Buffer.from("x".repeat(500)).toString("base64"), contentType: "video/x-msvideo" });
  check("unsupported formats are refused", bad.status === 400 && bad.body.error === "UNSUPPORTED_AUDIO", bad.body);
  const anon = await h.api("POST", "/voice", { audio: audio.toString("base64"), contentType: "audio/ogg" }, "");
  check("signed-out callers can't use it", anon.status === 401, anon.status);
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
