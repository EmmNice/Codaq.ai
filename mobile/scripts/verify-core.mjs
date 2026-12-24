#!/usr/bin/env node
/**
 * Verifies @codaq/core works inside the React Native bundle (see scripts/core-smoke.ts):
 *   1. bundles core-smoke.ts with Metro for Android using this app's metro.config.js,
 *   2. checks core came from packages/core/dist and Sucrase from this app's node_modules,
 *   3. runs the bundle in Node,
 *   4. compiles it with the hermesc that ships with React Native (Hermes bytecode),
 *   5. runs it in Hermes if HERMES_BIN points to a Hermes CLI (build: see mobile/README.md).
 * Run `npm run core:build` first.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, ".verify");
const bundle = join(out, "core-smoke.android.js");
mkdirSync(out, { recursive: true });

const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};

if (!existsSync(join(root, "../packages/core/dist/index.js"))) fail("packages/core/dist is missing. Run `npm run core:build` first.");

console.log("1. Metro bundle (android, production)…");
run("npx", ["expo", "export:embed", "--entry-file", "scripts/core-smoke.ts", "--platform", "android", "--dev", "false", "--minify", "false",
  "--bundle-output", bundle, "--sourcemap-output", `${bundle}.map`, "--assets-dest", join(out, "assets")]);

console.log("2. Module resolution…");
const map = JSON.parse(readFileSync(`${bundle}.map`, "utf8"));
const sources = (map.sections ?? [{ map }]).flatMap((s) => s.map.sources);
const core = sources.filter((s) => s.includes("packages/core/"));
const sucrase = sources.filter((s) => s.includes("/sucrase/"));
if (!core.some((s) => s.endsWith("dist/preview/build.js")) || !core.some((s) => s.endsWith("dist/index.js"))) fail("core entry points not bundled from dist/");
if (core.some((s) => s.includes("/src/"))) fail("core bundled from src/ instead of dist/");
// Source paths are relative to this app: "/node_modules/…" is mobile's, "/../node_modules/…" the repo root's.
const local = (s) => s.startsWith("/node_modules/") || s.startsWith(join(root, "node_modules") + "/");
if (!sucrase.length || !sucrase.every(local)) fail(`sucrase not resolved from mobile/node_modules: ${sucrase.find((s) => !local(s))}`);
console.log(`   ${core.length} core modules from dist/, ${sucrase.length} sucrase modules from mobile/node_modules`);

const check = (label, output) => {
  process.stdout.write(output.trimEnd().replace(/^/gm, "   ") + "\n");
  if (!output.includes("CORE SMOKE OK")) fail(`${label} run failed`);
};

console.log("3. Run in Node…");
check("Node", run(process.execPath, [bundle]));

console.log("4. Compile with React Native's hermesc…");
const require = createRequire(import.meta.url);
const platformDir = { linux: "linux64-bin", darwin: "osx-bin", win32: "win64-bin" }[process.platform];
const hermesc = join(dirname(require.resolve("hermes-compiler/package.json")), "hermesc", platformDir, process.platform === "win32" ? "hermesc.exe" : "hermesc");
const hbc = bundle.replace(/\.js$/, ".hbc");
run(hermesc, ["-emit-binary", "-O", "-w", "-out", hbc, bundle]);
console.log(`   ${hbc}`);

if (process.env.HERMES_BIN) {
  console.log(`5. Run bytecode in Hermes (${process.env.HERMES_BIN})…`);
  check("Hermes", run(process.env.HERMES_BIN, ["-b", hbc]));
} else {
  console.log("5. Skipped Hermes run (set HERMES_BIN to a Hermes CLI matching react-native/sdks/.hermesv1version).");
}
console.log("✓ @codaq/core verified for React Native");
