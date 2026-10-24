/**
 * Appium tests for a real Android device in AWS Device Farm (Appium server on :4723/wd/hub,
 * started by testspec.yml with the app installed). The APK must be a diagnostics build
 * (EXPO_PUBLIC_DIAGNOSTICS=1) pointed at the stage in config.json.
 *
 *   1. diagnostics: opens codaq://diagnostics and requires "DIAGNOSTICS PASS".
 *   2. live (when config.json has credentials): sign in, check the balance text, start a build,
 *      force a connection drop mid-task and background the app, then require the task to finish
 *      and its result to appear without user action. A second request is backgrounded with the
 *      socket left alone (the AppState path).
 * Prints one "RESULT <name> PASS|FAIL <detail>" line per test; exits non-zero on any failure.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { remote } from "webdriverio";

const cfg = JSON.parse(readFileSync(new URL("./config.json", import.meta.url), "utf8"));
const PKG = "ai.codaq.app";
const SHOTS = process.env.DEVICEFARM_SCREENSHOT_PATH || "./screenshots";
mkdirSync(SHOTS, { recursive: true });

const results = [];
const log = (...a) => console.log(new Date().toISOString(), ...a);
const byId = (id) => `android=new UiSelector().resourceId("${id}")`;
const byDesc = (d) => `android=new UiSelector().descriptionContains("${d}")`;

const driver = await remote({
  hostname: "127.0.0.1",
  port: 4723,
  path: "/wd/hub",
  logLevel: "warn",
  connectionRetryTimeout: 180_000,
  capabilities: { platformName: "Android", "appium:automationName": "UiAutomator2", "appium:newCommandTimeout": 900, "appium:autoGrantPermissions": true },
});

async function shot(name) {
  try {
    writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(await driver.takeScreenshot(), "base64"));
  } catch (e) {
    log("screenshot failed", name, e.message);
  }
}

/** The device log since the session started; the JS error of a crash is in ReactNativeJS / AndroidRuntime. */
async function saveLogcat(name) {
  try {
    const entries = await driver.getLogs("logcat");
    const lines = entries.map((e) => e.message);
    writeFileSync(`${process.env.DEVICEFARM_LOG_DIR || "."}/logcat-${name}.txt`, lines.join("\n"));
    for (const l of lines.filter((l) => /ReactNativeJS|AndroidRuntime|FATAL|ai\.codaq\.app|libc  |DEBUG   :/.test(l)).slice(-60)) log("  logcat", l.slice(0, 400));
  } catch (e) {
    log("logcat unavailable", e.message);
  }
}

async function waitFor(selector, timeout, label = selector) {
  const el = await driver.$(selector);
  await el.waitForExist({ timeout, interval: 1000, timeoutMsg: `timed out after ${timeout / 1000}s waiting for ${label}` });
  return el;
}

async function test(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: `${detail ?? ""} (${Math.round((Date.now() - started) / 1000)}s)` });
  } catch (e) {
    await shot(`fail-${name}`);
    await saveLogcat(name);
    results.push({ name, ok: false, detail: String(e.message ?? e).slice(0, 400) });
  }
  const r = results.at(-1);
  log(`RESULT ${r.name} ${r.ok ? "PASS" : "FAIL"} ${r.detail}`);
}

const dumpDiagnostics = async () => {
  const rows = await driver.$$(`android=new UiSelector().resourceIdMatches("diag-.*")`);
  const lines = [];
  for (const r of rows) lines.push(await r.getText().catch(() => "?"));
  return lines;
};

try {
  const caps = driver.capabilities;
  log("device", caps["appium:deviceName"] ?? caps.deviceName, "android", caps["appium:platformVersion"] ?? caps.platformVersion);

  if (!cfg.noDiagnostics) await test("diagnostics", async () => {
    await driver.execute("mobile: deepLink", { url: "codaq://diagnostics", package: PKG });
    const summary = await waitFor(byId("diag-summary"), 30_000);
    const deadline = Date.now() + 60_000;
    let text = await summary.getText();
    while (text.includes("RUNNING") && Date.now() < deadline) {
      await driver.pause(1000);
      text = await summary.getText();
    }
    for (const line of await dumpDiagnostics()) log("  ", line);
    await shot("diagnostics");
    if (!text.startsWith("DIAGNOSTICS PASS")) throw new Error(text);
    return text;
  });

  // Store-like builds have no diagnostics screen: read the running update from the
  // expo-updates log that logcat carries ("Launching update <id>" / embedded).
  if (cfg.otaUpdateId && cfg.noDiagnostics) {
    await test("ota-update-logcat", async () => {
      const deadline = Date.now() + 150_000;
      let seen = "";
      for (let i = 0; ; i++) {
        await driver.terminateApp(PKG);
        await driver.activateApp(PKG);
        await driver.pause(15_000);
        // Downloaded is not enough: require the app's own startup line saying this update runs.
        const lines = (await driver.getLogs("logcat")).map((e) => e.message).filter((l) => l.includes("[codaq] js="));
        for (const l of lines.slice(-3)) log("  logcat", l.slice(0, 260));
        seen += lines.join("\n");
        if (seen.includes(`[codaq] js=${cfg.otaUpdateId}`)) {
          await shot("ota-applied");
          return `launch ${i + 1}: running update ${cfg.otaUpdateId}`;
        }
        if (Date.now() > deadline) throw new Error(`update ${cfg.otaUpdateId} never appeared in the expo-updates log`);
      }
    });
  }

  if (cfg.otaUpdateId && !cfg.noDiagnostics) {
    await test("ota-update", async () => {
      // expo-updates downloads a newer update on launch and runs it from the next cold start.
      const deadline = Date.now() + 150_000;
      for (;;) {
        await driver.terminateApp(PKG);
        await driver.activateApp(PKG);
        await driver.pause(12_000);
        await driver.execute("mobile: deepLink", { url: "codaq://diagnostics", package: PKG });
        const row = await waitFor(byId("diag-ota (info)"), 30_000);
        const text = await row.getText();
        log("  ", text);
        if (text.includes(cfg.otaUpdateId)) {
          await shot("ota-applied");
          return text;
        }
        if (Date.now() > deadline) throw new Error(`update ${cfg.otaUpdateId} not applied; diagnostics says: ${text}`);
      }
    });
  }

  // DEVICEFARM_DEVICE_NAME is the serial; match the model ("Pixel 8") instead.
  const info = await driver.execute("mobile: deviceInfo").catch(() => ({}));
  const device = `${info.manufacturer ?? ""} ${info.model ?? ""}`.trim();
  log("model", device, "api", info.apiVersion ?? "?");
  // One account is shared by the devices of a run; the plan allows 2 tasks at once.
  const live = cfg.email && cfg.password && (!cfg.liveDevices?.length || cfg.liveDevices.some((d) => device.toLowerCase().includes(d.toLowerCase())));
  log(live ? "live tests: on" : "live tests: off for this device");
  if (live) {
    await driver.terminateApp(PKG);
    await driver.activateApp(PKG);

    await test("sign-in", async () => {
      // A cold start lands on sign-in (signed out); diagnostics was a separate screen.
      const email = await waitFor(byId("signin-email"), 60_000);
      await email.setValue(cfg.email);
      await (await driver.$(byId("signin-password"))).setValue(cfg.password);
      await driver.hideKeyboard().catch(() => undefined);
      await (await driver.$(byId("signin-submit"))).click();
      const balance = await waitFor(byId("home-balance"), 60_000, "home screen");
      const text = await balance.getText();
      await shot("home");
      if (cfg.expectBalanceText && text !== cfg.expectBalanceText) throw new Error(`balance shows "${text}", expected "${cfg.expectBalanceText}"`);
      return `balance ${text}`;
    });

    await test("build-with-drop-and-background", async () => {
      await (await waitFor(byId("home-prompt"), 10_000)).setValue(cfg.prompt);
      await driver.hideKeyboard().catch(() => undefined);
      await (await driver.$(byId("home-build"))).click();
      await waitFor(byDesc("task-stage-generating"), 120_000, "task generating");
      await driver.pause(4000);
      await shot("task-running");
      // Drop the connection like the OS does; the server keeps working on the old one.
      await (await driver.$(byId("diag-drop"))).click();
      await waitFor(byDesc("task-stage-reconnecting"), 20_000, "reconnecting state");
      await shot("task-reconnecting");
      await driver.execute("mobile: backgroundApp", { seconds: 25 });
      await waitFor(byDesc("task-idle turns-1"), 15 * 60_000, "task finished and its result shown");
      await driver.pause(6000); // preview render (the app switches to Preview when a build lands)
      await shot("task-done-preview");
      // The built app must actually render in the WebView (not the empty placeholder).
      const contexts = await driver.getContexts();
      const web = contexts.find((c) => String(c.id ?? c).startsWith("WEBVIEW"));
      if (web) {
        await driver.switchContext(String(web.id ?? web));
        const text = await driver.execute(() => document.body.innerText);
        await driver.switchContext("NATIVE_APP");
        if (/Nothing to preview yet/.test(text) || !/Hello from Android/i.test(text)) throw new Error(`preview shows: ${text.slice(0, 120)}`);
        log("preview text:", text.slice(0, 120).replace(/\s+/g, " "));
      } else {
        const placeholder = await driver.$(`android=new UiSelector().textContains("Nothing to preview yet")`);
        if (await placeholder.isExisting()) throw new Error("preview shows the empty placeholder");
        const heading = await driver.$(`android=new UiSelector().textContains("Hello from Android")`);
        if (!(await heading.isExisting())) throw new Error("built app's heading not visible in the preview");
        log("preview: heading visible (accessibility tree)");
      }
      await (await driver.$(`android=new UiSelector().text("Chat")`)).click();
      const turns = await driver.$$(`android=new UiSelector().resourceIdMatches("turn-.*")`);
      if (turns.length !== 1) throw new Error(`expected 1 saved turn, found ${turns.length}`);
      await shot("task-done-chat");
      return "result appeared after drop + background";
    });

    await test("background-with-live-socket", async () => {
      const chat = await driver.$(`android=new UiSelector().text("Chat")`);
      if (await chat.isExisting()) await chat.click();
      const input = await waitFor(`android=new UiSelector().descriptionContains("Message Codaq")`, 10_000, "chat input");
      await input.setValue(cfg.followUp);
      await driver.hideKeyboard().catch(() => undefined);
      await (await driver.$(`android=new UiSelector().description("Send")`)).click();
      await waitFor(byDesc("task-stage-generating"), 120_000, "second task generating");
      await driver.execute("mobile: backgroundApp", { seconds: 60 });
      await waitFor(byDesc("task-idle turns-2"), 15 * 60_000, "second task finished");
      await driver.pause(6000);
      await shot("followup-done");
      return "result appeared after 60s in background";
    });
  }
} finally {
  await driver.deleteSession().catch(() => undefined);
}

const failed = results.filter((r) => !r.ok);
log(`SUMMARY ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
