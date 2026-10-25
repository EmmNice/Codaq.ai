/**
 * Runs mobile/devicefarm/run.mjs on real Android devices in AWS Device Farm (us-west-2) against
 * the CodaqLab stack, end to end in one process so the shared test-account lock is held the
 * whole time:
 *   1. creates a throwaway PRO account with $5.00 of test credit (eval Harness: SES simulator
 *      address, test lock, cleanup),
 *   2. packages the Appium suite with that account in config.json,
 *   3. uploads the APK, suite and test spec, schedules the run, waits, prints each device's
 *      RESULT lines and downloads screenshots and logs to mobile/.verify/devicefarm/<run>/,
 *   4. deletes the account (always).
 *
 *   cd services/api && npx tsx ../../mobile/devicefarm/orchestrate.ts <apk>
 * Env: DF_DEVICES (comma-separated device ARNs), DF_LIVE_DEVICES (names that run the live
 * build test; others run diagnostics only), DF_DEADLINE_MIN (default 27), DF_STACK (default CodaqLab).
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Harness } from "../../services/api/eval/harness.js";

const here = dirname(fileURLToPath(import.meta.url));
const apk = resolve(process.argv[2] ?? join(here, "../android/app/build/outputs/apk/release/app-release.apk"));
const REGION = "us-west-2";
const deadline = Date.now() + Number(process.env.DF_DEADLINE_MIN ?? 27) * 60_000;
const devices = (process.env.DF_DEVICES ?? "").split(",").filter(Boolean);
if (!existsSync(apk) || !devices.length) throw new Error("usage: DF_DEVICES=arn,... npx tsx orchestrate.ts <apk>");

const aws = <T = Record<string, any>>(...args: string[]): T => JSON.parse(execFileSync("aws", ["devicefarm", ...args, "--region", REGION, "--output", "json"], { encoding: "utf8" }) || "{}");
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function upload(project: string, file: string, type: string): Promise<string> {
  const { upload: u } = aws("create-upload", "--project-arn", project, "--name", basename(file), "--type", type);
  execFileSync("curl", ["-sS", "--fail", "-T", file, u.url]);
  for (;;) {
    const { upload: s } = aws("get-upload", "--arn", u.arn);
    if (s.status === "SUCCEEDED") return u.arn;
    if (s.status === "FAILED") throw new Error(`${type} upload failed: ${s.metadata ?? s.message}`);
    await sleep(3000);
  }
}

// The APK must be built for the same stack (EXPO_PUBLIC_* from that stack's outputs).
const STACK = process.env.DF_STACK ?? "CodaqLab";
const harness = new Harness(STACK);
let runArn = "";
try {
  log(`creating ${STACK} test account (takes the shared test-account lock)…`);
  await harness.setup(5_000_000);
  const h = harness as unknown as { email: string; password: string };

  // Suite package: run.mjs + config.json, packed as the tgz testspec.yml unpacks.
  const work = join(here, "../.verify/devicefarm-pkg");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  for (const f of ["package.json", "run.mjs"]) copyFileSync(join(here, f), join(work, f));
  writeFileSync(
    join(work, "config.json"),
    JSON.stringify({
      email: h.email,
      password: h.password,
      expectBalanceText: "$5.00",
      liveDevices: (process.env.DF_LIVE_DEVICES ?? "").split(",").filter(Boolean),
      prompt: "Build a one-page counter app: a big heading that says Hello from Android and a button that counts clicks.",
      followUp: "Make the heading pink.",
      otaUpdateId: process.env.DF_OTA_UPDATE_ID || undefined,
      noDiagnostics: process.env.DF_NO_DIAGNOSTICS === "1",
      skipBuild: process.env.DF_SKIP_BUILD === "1",
      chatCopy: process.env.DF_CHAT_COPY === "1",
    }),
  );
  execFileSync("npm", ["pack", "--silent"], { cwd: work });
  const tgz = readdirSync(work).find((f) => f.endsWith(".tgz"))!;
  const zip = join(work, "suite.zip");
  execFileSync("zip", ["-q", "-j", zip, join(work, tgz)]);

  const project = aws<{ projects: { name: string; arn: string }[] }>("list-projects").projects.find((p) => p.name === "codaq-mobile")?.arn ?? aws("create-project", "--name", "codaq-mobile").project.arn;
  const rules = JSON.stringify([{ attribute: "ARN", operator: "IN", value: JSON.stringify(devices) }]);
  const pool = aws("create-device-pool", "--project-arn", project, "--name", `codaq-${Date.now()}`, "--rules", rules).devicePool.arn;
  log("uploading APK, suite and test spec…");
  const [appArn, pkgArn, specArn] = [
    await upload(project, apk, "ANDROID_APP"),
    await upload(project, zip, "APPIUM_NODE_TEST_PACKAGE"),
    await upload(project, join(here, "testspec.yml"), "APPIUM_NODE_TEST_SPEC"),
  ];
  runArn = aws("schedule-run", "--project-arn", project, "--app-arn", appArn, "--device-pool-arn", pool, "--name", `mobile ${new Date().toISOString()}`,
    "--test", JSON.stringify({ type: "APPIUM_NODE", testPackageArn: pkgArn, testSpecArn: specArn }), "--execution-configuration", JSON.stringify({ jobTimeoutMinutes: 25 })).run.arn;
  log("run scheduled", runArn);

  let run: Record<string, any> = {};
  for (;;) {
    run = aws("get-run", "--arn", runArn).run;
    log(`run ${run.status} ${run.result ?? ""} ${JSON.stringify(run.counters ?? {})}`);
    if (run.status === "COMPLETED") break;
    if (Date.now() > deadline) {
      log("deadline reached: stopping the run before deleting the test account");
      aws("stop-run", "--arn", runArn);
      await sleep(30_000);
      run = aws("get-run", "--arn", runArn).run;
      break;
    }
    await sleep(30_000);
  }

  const out = join(here, "../.verify/devicefarm", runArn.split("/").pop()!);
  mkdirSync(out, { recursive: true });
  for (const job of aws<{ jobs: any[] }>("list-jobs", "--arn", runArn).jobs) {
    const name = `${job.device.name} (Android ${job.device.os})`;
    log(`== ${name}: ${job.result}`);
    const dir = join(out, job.device.name.replace(/\W+/g, "-"));
    mkdirSync(dir, { recursive: true });
    for (const type of ["FILE", "SCREENSHOT"]) {
      for (const a of aws<{ artifacts: any[] }>("list-artifacts", "--arn", job.arn, "--type", type).artifacts) {
        const file = join(dir, `${a.name.replace(/\W+/g, "-")}.${a.extension}`);
        execFileSync("curl", ["-sS", "-o", file, a.url]);
        if (a.type === "CUSTOMER_ARTIFACT") execFileSync("unzip", ["-q", "-o", file, "-d", join(dir, "customer")]);
      }
    }
    const results = execFileSync("sh", ["-c", `grep -rh "RESULT \\|SUMMARY \\|  PASS \\|  FAIL \\|device " "${dir}/customer" 2>/dev/null | sort -u -k2 || true`], { encoding: "utf8" });
    console.log(results.split("\n").map((l) => `   ${l}`).join("\n"));
  }
  log(`artifacts in ${out}`);
} finally {
  log("deleting the test account and releasing the lock…");
  await harness.teardown().catch((e) => console.error("teardown failed", e));
}
