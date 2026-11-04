#!/usr/bin/env node
/**
 * Stops a store build that would be wrong or rejected. Runs on EAS before install
 * (package.json "eas-build-pre-install") and locally with `npm run release:check`.
 * Only enforces for store profiles (production); other profiles just print what they build.
 *
 * Checks: every EXPO_PUBLIC_* value present and pointing at the prod stack (not dev/lab or the
 * placeholders in .env.example), diagnostics off, an AAB (Play only takes bundles), remote
 * version codes, the production update channel, and the Play target-SDK floor.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const profileName = process.env.EAS_BUILD_PROFILE ?? process.argv[2] ?? "production";
const eas = JSON.parse(readFileSync(join(root, "eas.json"), "utf8"));
const p = eas.build[profileName];
if (!p) throw new Error(`no eas.json build profile "${profileName}"`);
const merged = { ...eas.build[p.extends ?? ""], ...p, env: { ...eas.build[p.extends ?? ""]?.env, ...p.env } };
const env = { ...merged.env, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("EXPO_PUBLIC_"))) };
const STORE = ["production"];

const problems = [];
const need = (ok, msg) => ok || problems.push(msg);

if (STORE.includes(profileName)) {
  for (const k of ["EXPO_PUBLIC_USER_POOL_ID", "EXPO_PUBLIC_USER_POOL_CLIENT_ID", "EXPO_PUBLIC_HTTP_API_URL", "EXPO_PUBLIC_WS_URL", "EXPO_PUBLIC_SITE_URL"]) {
    need(env[k] && !/X{4,}|xxx\./.test(env[k]), `${k} is missing or a placeholder`);
  }
  need(env.EXPO_PUBLIC_STAGE === "prod", `EXPO_PUBLIC_STAGE must be "prod" (is "${env.EXPO_PUBLIC_STAGE}")`);
  need(env.EXPO_PUBLIC_DIAGNOSTICS !== "1", "EXPO_PUBLIC_DIAGNOSTICS must be off in a store build");
  // Other stages' endpoints, so a copy-paste can't ship a store app talking to dev or lab.
  const otherStages = ["er4nu6o28i", "0p0bz3bbm4", "us-east-1_e6eNSbCs3", "38s3rqoltj1psesp6ga8e99tl1", "sn25o8fkvh", "1n5eh5ewzf", "us-east-1_CAOgq70mO", "1i6nlbo1gh4tp0ohct8f5n0nup"];
  for (const [k, v] of Object.entries(env)) need(!otherStages.some((s) => String(v).includes(s)), `${k} points at the dev or lab stack`);
  need(/^https:\/\//.test(env.EXPO_PUBLIC_HTTP_API_URL ?? "") && /^wss:\/\//.test(env.EXPO_PUBLIC_WS_URL ?? ""), "API must be https:// and the WebSocket wss://");
  need(merged.channel === "production", `update channel must be "production" (is "${merged.channel}")`);
  need((merged.android?.buildType ?? "app-bundle") === "app-bundle", "Google Play needs an app bundle (android.buildType app-bundle)");
  need(merged.distribution !== "internal", "store builds can't use internal distribution");
  need(eas.cli?.appVersionSource === "remote" && merged.autoIncrement === true, "version codes must auto-increment (appVersionSource remote + autoIncrement)");
  // In-app Bachs checkout is fine for the APK people install directly, but Google Play and the App
  // Store refuse apps that sell digital plans outside their own billing, unless enrolled in an
  // alternative-billing program. Opt in explicitly once that's in place.
  need(env.EXPO_PUBLIC_PURCHASE_LINKS !== "1" || env.CODAQ_STORE_BILLING_APPROVED === "1", "EXPO_PUBLIC_PURCHASE_LINKS=1 sells plans with Bachs checkout: a store build needs Play/App Store billing or an approved alternative-billing program first (then set CODAQ_STORE_BILLING_APPROVED=1). See mobile/README.md");
}

// Google Play target-SDK floor for new apps and updates (API 36 since 31 Aug 2026).
const PLAY_MIN_TARGET_SDK = 36;
try {
  const toml = readFileSync(join(root, "node_modules/react-native/gradle/libs.versions.toml"), "utf8");
  const target = Number(toml.match(/^targetSdk\s*=\s*"(\d+)"/m)?.[1]);
  need(target >= PLAY_MIN_TARGET_SDK, `targetSdk ${target} is below Google Play's minimum ${PLAY_MIN_TARGET_SDK}`);
} catch {
  /* node_modules not installed yet (EAS pre-install): checked again by expo-doctor */
}

if (problems.length) {
  console.error(`✗ release guard: "${profileName}" is not safe to build:\n  - ${problems.join("\n  - ")}`);
  process.exit(1);
}
console.log(`✓ release guard: profile "${profileName}" (stage ${env.EXPO_PUBLIC_STAGE ?? "?"}, channel ${merged.channel ?? "-"})${STORE.includes(profileName) ? " is store-safe" : " (not a store profile)"}`);
