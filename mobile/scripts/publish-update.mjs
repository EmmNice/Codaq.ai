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
Object.assign(env, p.env ?? {}, { EXPO_NO_DOTENV: "1", CODAQ_PROFILE: profile });
console.log(`Publishing to channel "${p.channel}" (stage ${env.EXPO_PUBLIC_STAGE}): ${message}`);
execFileSync("npx", ["--yes", "eas-cli@latest", "update", "--channel", p.channel, "--message", message, "--platform", "android", "--non-interactive"], {
  cwd: root,
  env,
  stdio: "inherit",
});
