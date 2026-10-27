#!/usr/bin/env node
/**
 * Publishes an OTA update (EAS Update) for one eas.json profile:
 *   node scripts/publish-update.mjs <preview|lab> "message"
 *
 * The JS bundle bakes in EXPO_PUBLIC_* at publish time, so the stage settings come from that
 * profile's env in eas.json, and .env files are ignored (a local .env pointing at another stage
 * must never leak into an update). Only JS/asset changes can ship this way: a native change
 * (new native module, app.json plugin/permission change) needs a new build and a `version` bump
 * in app.json, because runtimeVersion follows the app version.
 *
 * "production" is refused here: production updates need the user's go-ahead (docs/COORDINATION.md).
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [profile, ...msg] = process.argv.slice(2);
const message = msg.join(" ").trim();
const { build } = JSON.parse(readFileSync(join(root, "eas.json"), "utf8"));
const p = build[profile ?? ""];
if (!p?.channel || !message) {
  console.error('usage: node scripts/publish-update.mjs <preview|lab> "what changed"');
  process.exit(1);
}
if (profile === "production") {
  console.error("Refusing to publish to production from this script; that needs explicit approval.");
  process.exit(1);
}

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("EXPO_PUBLIC_")));
// CODAQ_PROFILE is deliberately NOT set: it changes app.config.js output, which is part of the
// fingerprint (runtimeVersion). Updates must be published with the same config the builds used,
// or they get a runtime no installed build has and are never delivered (2026-10-24).
delete env.CODAQ_PROFILE;
Object.assign(env, p.env ?? {}, { EXPO_NO_DOTENV: "1" });
// The Expo access token: from the environment, else from AWS Secrets Manager (codaq/expo-token),
// so any agent with the AWS role can publish without the token living in a shell or the repo.
if (!env.EXPO_TOKEN) {
  try {
    env.EXPO_TOKEN = execFileSync("aws", ["secretsmanager", "get-secret-value", "--secret-id", "codaq/expo-token", "--query", "SecretString", "--output", "text"], { encoding: "utf8", env: { ...process.env, AWS_REGION: process.env.AWS_REGION ?? "us-east-1" } }).trim();
  } catch {
    console.error("✗ No EXPO_TOKEN, and none in AWS Secrets Manager (codaq/expo-token). Create one at expo.dev → Account settings → Access tokens.");
    process.exit(1);
  }
}
console.log(`Publishing to channel "${p.channel}" (stage ${env.EXPO_PUBLIC_STAGE}): ${message}`);
// Refuse to publish an update no build can run: compare with the runtime of the latest finished
// build on this channel.
const run = (args) => execFileSync("npx", ["--yes", "eas-cli@latest", ...args], { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const fingerprint = JSON.parse(execFileSync("npx", ["expo-updates", "fingerprint:generate", "--platform", "android"], { cwd: root, env, encoding: "utf8" })).hash;
const builds = JSON.parse(run(["build:list", "--platform", "android", "--status", "finished", "--channel", p.channel, "--limit", "1", "--json", "--non-interactive"]) || "[]");
const buildRuntime = builds[0]?.runtime?.version ?? builds[0]?.runtimeVersion;
if (buildRuntime && buildRuntime !== fingerprint && !process.argv.includes("--force")) {
  console.error(`✗ This update's runtime ${fingerprint} doesn't match the latest "${p.channel}" build (${buildRuntime}).`);
  console.error("  Native code or app config changed since that build: make a new build first (or pass --force).");
  process.exit(1);
}
console.log(`runtime ${fingerprint}${buildRuntime ? " (matches the latest build)" : " (no finished EAS build on this channel to compare)"}`);
// eas-cli now requires --environment with --non-interactive. Our EXPO_PUBLIC_* values come from
// eas.json (set in env above); the EAS environment only adds variables stored on expo.dev.
execFileSync("npx", ["--yes", "eas-cli@latest", "update", "--channel", p.channel, "--environment", "preview", "--message", message, "--platform", "android", "--non-interactive"], {
  cwd: root,
  env,
  stdio: "inherit",
});
