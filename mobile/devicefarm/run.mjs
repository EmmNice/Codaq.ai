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

  // Store-like builds: the installed app must start and show its first screen.
  if (cfg.noDiagnostics) await test("install-and-launch", async () => {
    await driver.activateApp(PKG);
    const first = await waitFor(`android=new UiSelector().textMatches("Log in to Codaq|.*what are we working on today\\?")`, 60_000, "first screen");
    await shot("launch");
    return `installed and opened: "${await first.getText()}"`;
  });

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

    const byText = (x) => `android=new UiSelector().text("${x}")`;
    const tap = async (sel, label, timeout = 15_000) => (await waitFor(sel, timeout, label)).click();
    const link = (url) => driver.execute("mobile: deepLink", { url, package: PKG });

    // Retries a tap until `next` appears (a first tap can land while a screen is still animating).
    const tapUntil = async (sel, next, label) => {
      for (let i = 0; i < 3; i++) {
        await (await waitFor(sel, 15_000, label)).click();
        if (await (await driver.$(next)).waitForExist({ timeout: 4_000 }).catch(() => false)) return;
      }
      throw new Error(`tapping ${label} didn't open the next screen`);
    };
    const emailForm = async () => {
      if (await (await driver.$(byId("signin-email"))).isExisting()) return;
      await tapUntil(byDesc("Continue with Email"), byId("signin-email"), "Continue with Email");
    };

    // Signed-out screens, as the web shows them: options, more options, email form, sign-up.
    await test("auth-screens", async () => {
      await waitFor(byDesc("Continue with Email"), 60_000, "Continue with Email");
      await driver.pause(1000);
      await shot("ui-login-options");
      await tapUntil(byText("View more options"), byDesc("Continue with GitHub"), "View more options");
      await shot("ui-login-more");
      await tapUntil(byDesc("Continue with Google"), `android=new UiSelector().textContains("sign-in is coming soon")`, "Google");
      await shot("ui-login-google-note");
      await tapUntil(byText("Create an account"), byText("Create a Codaq account"), "Create an account");
      await shot("ui-signup-options");
      await tapUntil(byDesc("Continue with Email"), byText("Sign up with email"), "Email (sign-up)");
      await driver.pause(800);
      await shot("ui-signup-email-keyboard");
      await driver.hideKeyboard().catch(() => undefined);
      await driver.pause(600);
      await shot("ui-signup-email");
      await tapUntil(byDesc("Back"), byText("Create a Codaq account"), "Back");
      await tapUntil(byText("Log in"), byText("Log in to Codaq"), "Log in link");
      await emailForm();
      await shot("ui-login-email");
      return "options, more, Google note, sign-up, email forms";
    });

    // No network: the error must be a plain sentence, never the raw Java exception.
    await test("offline-sign-in-message", async () => {
      try {
        await driver.execute("mobile: setConnectivity", { wifi: false, data: false });
      } catch {
        // Wi-Fi-only tablets have no "phone" service: the data switch fails after Wi-Fi went off.
        try {
          await driver.execute("mobile: setConnectivity", { wifi: false });
        } catch (e) {
          await driver.execute("mobile: setConnectivity", { wifi: true }).catch(() => undefined);
          await driver.pause(10000);
          return `skipped: can't switch connectivity on this device (${String(e.message).slice(0, 80)})`;
        }
      }
      try {
        await driver.pause(3000);
        await emailForm();
        await (await driver.$(byId("signin-email"))).setValue("offline@example.com");
        await (await driver.$(byId("signin-password"))).setValue("Offline-test-1");
        await driver.hideKeyboard().catch(() => undefined);
        await (await driver.$(byId("signin-submit"))).click();
        const alert = await waitFor(`android=new UiSelector().textContains("connected to the internet")`, 30_000, "offline message");
        const text = await alert.getText();
        await shot("ui-login-offline");
        const raw = await driver.$(`android=new UiSelector().textMatches("(?i).*(java\\.|exception|fetch failed).*")`);
        if (await raw.isExisting()) throw new Error(`raw error shown: ${await raw.getText()}`);
        return text;
      } finally {
        await driver.execute("mobile: setConnectivity", { wifi: true, data: true }).catch(() => driver.execute("mobile: setConnectivity", { wifi: true }).catch(() => undefined));
        await driver.pause(15000);
      }
    });

    await test("sign-in", async () => {
      await waitFor(`android=new UiSelector().textMatches("Log in to Codaq|Two-factor.*")`, 60_000, "log-in screen");
      await emailForm();
      const email = await waitFor(byId("signin-email"), 10_000);
      await email.clearValue().catch(() => undefined);
      await email.setValue(cfg.email);
      const pw = await driver.$(byId("signin-password"));
      await pw.clearValue().catch(() => undefined);
      await pw.setValue(cfg.password);
      await driver.hideKeyboard().catch(() => undefined);
      // Retry while the network comes back after the offline test (the app shows "Can't reach Codaq").
      for (let i = 0; ; i++) {
        await (await driver.$(byId("signin-submit"))).click();
        if (await (await driver.$(byId("home-prompt"))).waitForExist({ timeout: 30_000 }).catch(() => false)) break;
        if (i === 2) throw new Error("home screen didn't open after 3 sign-in attempts");
        await driver.pause(5000);
      }
      // The balance is in the menu's "Manage your plan" card, as on the web.
      await (await driver.$(byDesc("Open menu"))).click();
      const credit = await waitFor(`android=new UiSelector().textContains("credit left")`, 10_000, "credit left");
      const text = await credit.getText();
      await (await driver.$(byDesc("Close menu"))).click();
      await driver.pause(500);
      // Devices in one run share the account, so another device's chat may already have spent a few cents.
      const shown = Number(/\$([\d,.]+)/.exec(text)?.[1]?.replace(/,/g, "") ?? NaN);
      const expected = Number(/\$([\d,.]+)/.exec(cfg.expectBalanceText ?? "")?.[1] ?? NaN);
      if (cfg.expectBalanceText && !(shown <= expected && shown >= expected - 0.1 && /^\$\d[\d,]*\.\d{2} credit left$/.test(text))) throw new Error(`balance shows "${text}", expected about "${cfg.expectBalanceText} credit left"`);
      return text;
    });

    // Signed-in screens next to their web versions: home, menu, library, settings, dark theme.
    await test("app-screens", async () => {
      await shot("ui-home");
      await tapUntil(byDesc("Open menu"), byDesc("Close menu"), "menu");
      await waitFor(`android=new UiSelector().textMatches("(?i)recent projects")`, 10_000, "drawer");
      await driver.pause(500);
      await shot("ui-menu");
      await tap(byDesc("Close menu"), "close menu");
      await link("codaq://projects");
      await waitFor(byText("All your projects."), 15_000, "library");
      await shot("ui-library");
      await link("codaq://settings");
      await waitFor(byText("Manage your account, security and how Codaq works for you."), 15_000, "settings");
      await shot("ui-settings");
      await link("codaq://plans");
      await waitFor(byText("Plans & billing"), 15_000, "plans & billing");
      await shot("ui-plans-billing");
      // Old Settings links forward to the page that has it now.
      await link("codaq://settings/billing");
      await waitFor(byText("Plans & billing"), 15_000, "settings/billing forwards to Plans & billing");
      // The theme lives in the account menu (Settings doesn't repeat it).
      await link("codaq://");
      await waitFor(byId("home-prompt"), 15_000, "home");
      if (!(await (await driver.$(byId("workspace-switcher"))).isExisting())) await tapUntil(byDesc("Open menu"), byDesc("Close menu"), "menu");
      await tap(byId("account-menu"), "account menu", 10_000);
      await tap(byDesc("Dark"), "Dark theme", 10_000);
      const closeM = await driver.$(byDesc("Close menu"));
      if (await closeM.isExisting()) await closeM.click();
      await driver.pause(800);
      // Typing in Settings: the field stays visible above the keyboard.
      await link("codaq://settings/profile");
      const uname = await waitFor(`//android.widget.EditText[@content-desc="Username" or @text="Username"] | (//android.widget.EditText)[3]`, 15_000, "username field");
      await uname.click();
      await driver.pause(1500);
      const { height: winH } = await driver.getWindowSize();
      const loc = await uname.getLocation();
      const size = await uname.getSize();
      const shown = await driver.isKeyboardShown().catch(() => true);
      await shot("ui-settings-keyboard");
      if (shown && loc.y + size.height > winH * 0.62) throw new Error(`the username field is under the keyboard (bottom at ${Math.round(loc.y + size.height)} of ${winH})`);
      await driver.hideKeyboard().catch(() => undefined);
      await link("codaq://");
      await waitFor(byId("home-prompt"), 15_000, "home");
      await shot("ui-home-dark");
      await link("codaq://settings");
      await waitFor(byText("Settings"), 15_000);
      await shot("ui-settings-dark");
      await link("codaq://");
      await waitFor(byId("home-prompt"), 15_000, "home");
      return "home, menu, library, settings, billing, dark theme";
    });

    // Import / Deployments / Integrations / Plans / workspaces open inside the app (not the browser).
    await test("in-app-screens", async () => {
      const inApp = async (label) => {
        const pkg = await driver.getCurrentPackage();
        if (pkg !== PKG) throw new Error(`${label} left the app (now in ${pkg})`);
      };
      const viaMenu = async (item, until, name) => {
        await link("codaq://");
        await waitFor(byId("home-prompt"), 15_000, "home");
        const pinned = await (await driver.$(byId("workspace-switcher"))).isExisting();
        if (!pinned) await tapUntil(byDesc("Open menu"), byDesc("Close menu"), "menu");
        // Less-used pages sit under More (like Replit).
        if (!(await (await driver.$(`android=new UiSelector().text("${item}")`)).isExisting())) await tap(byText("More"), "More", 10_000);
        await tap(`android=new UiSelector().text("${item}")`, item, 10_000);
        await waitFor(until, 20_000, name);
        await driver.pause(800);
        await inApp(item);
        await shot(`ui-${name}`);
      };
      await viaMenu("Import", byText("Choose a .zip or files"), "import");
      if (await (await driver.$(byText("Import by URL"))).isExisting()) throw new Error("Import still shows GitHub/GitLab import");
      // Repositories are picked from the chat box (Home and the project chat).
      await link("codaq://");
      await tap(byId("plus-menu"), "+ in the chat box", 15_000);
      await tap(byId("plus-repo"), "Work on a repository in the + menu", 10_000);
      await waitFor(byText("Work on a repository"), 15_000, "repository picker");
      // The Connect / Sign in button must be on screen in full (it was cut off once).
      const connect = await waitFor(`android=new UiSelector().textMatches("(Connect|Sign in with) GitHub")`, 20_000, "Connect GitHub in the picker");
      const { height: H } = await driver.getWindowSize();
      const cl = await connect.getLocation();
      const cs = await connect.getSize();
      await shot("ui-repo-picker");
      if (cl.y + cs.height > H - 40) throw new Error(`Connect GitHub is cut off (bottom ${Math.round(cl.y + cs.height)} of ${H})`);
      await driver.back();
      await viaMenu("Deployments", `android=new UiSelector().textContains("Where your apps are live")`, "deployments");
      await viaMenu("Integrations", `android=new UiSelector().textContains("Connect your Git and hosting accounts")`, "integrations");
      await link("codaq://settings/notifications");
      await waitFor(byText("Email notifications"), 15_000, "notification settings");
      await shot("ui-settings-notifications");
      await link("codaq://");
      await waitFor(byId("home-prompt"), 15_000, "home");
      await tap(byDesc("Notifications"), "notification bell", 10_000);
      await waitFor(`android=new UiSelector().textMatches("Nothing yet.*|Notification settings")`, 15_000, "notification center");
      await shot("ui-notifications");
      await driver.back();
      await link("codaq://settings/api");
      await waitFor(byText("OpenAI"), 20_000, "API integration (own keys)");
      await shot("ui-settings-api");
      await link("codaq://settings/data");
      await waitFor(byText("Export apps"), 15_000, "export apps");
      await shot("ui-settings-export");
      await link("codaq://plans");
      await waitFor(byText("Plans & billing"), 15_000, "plans");
      await driver.pause(500);
      await shot("ui-plans");
      await link("codaq://");
      await waitFor(byId("home-prompt"), 15_000, "home");
      if (!(await (await driver.$(byId("workspace-switcher"))).isExisting())) await tapUntil(byDesc("Open menu"), byDesc("Close menu"), "menu");
      await tap(byId("workspace-switcher"), "workspace switcher", 10_000);
      await waitFor(byText("Personal workspace"), 10_000, "workspace list");
      await shot("ui-workspaces");
      // Leave the drawer closed for the next test (pinned sidebar on wide screens has no ✕).
      const closeMenu = await driver.$(byDesc("Close menu"));
      if (await closeMenu.isExisting()) await closeMenu.click();
      await link("codaq://");
      // Tablets: landscape is ≥ 900dp wide, so the sidebar is pinned (no menu button).
      const info = await driver.execute("mobile: deviceInfo").catch(() => ({}));
      if (/tablet|SM-X|SM-T/i.test(`${info.model ?? ""}`)) {
        await driver.setOrientation("LANDSCAPE");
        await driver.pause(2500);
        await waitFor(byId("workspace-switcher"), 15_000, "pinned sidebar in landscape");
        await shot("ui-home-landscape");
        await link("codaq://deployments");
        await driver.pause(1500);
        await shot("ui-deployments-landscape");
        await driver.setOrientation("PORTRAIT");
        await driver.pause(1500);
        await link("codaq://");
      }
      const { width, height } = await driver.getWindowSize();
      return `import, upload, deployments, integrations, notifications, api keys, export, plans, workspaces · window ${width}×${height}px`;
    });

    // Chat text: press and hold to highlight and copy; a single tap must not select or copy.
    // Paid chat controls: Ask first / Autonomous and Plan mode live in Settings; the picker lists the
    // plan's models; a locked mode opens the Unlock sheet; "+" holds attach, Plan and repository.
    await test("paid-chat-controls", async () => {
      const notes = [];
      await link("codaq://settings/agent");
      await waitFor(byText("How Codaq works"), 15_000, "AI & agent settings");
      await tap(byId("autonomy-ask"), "Ask first", 10_000);
      const planToggle = await waitFor(byDesc("Plan mode by default"), 10_000, "Plan mode by default");
      if ((await planToggle.getAttribute("checked")) === "true") await planToggle.click();
      await driver.pause(500);
      await shot("ui-settings-agent");
      notes.push("settings: Ask first + Plan default off");
      await link("codaq://");
      await waitFor(byId("home-prompt"), 15_000, "home");
      if (await (await driver.$(byId("home-autonomy"))).isExisting()) throw new Error("Ask first / Autonomous is still in the chat box");
      await tap(`android=new UiSelector().descriptionStartsWith("AI mode:")`, "model picker", 10_000);
      await waitFor(byText("Or pick a model on your plan"), 10_000, "models on the plan");
      await shot("ui-picker-paid");
      const max = await driver.$(byText("Codaq Max"));
      if (await max.isExisting()) {
        await max.click();
        await waitFor(byId("unlock-sheet"), 10_000, "Unlock sheet for a locked mode");
        await shot("ui-unlock-sheet");
        await tap(byText("Not now"), "Not now", 5_000);
        notes.push("locked mode opens Unlock");
      } else {
        await driver.back();
        notes.push("no locked mode on this plan");
      }
      await tap(byId("plus-menu"), "+ menu", 10_000);
      await waitFor(byId("plus-repo"), 10_000, "+ menu items");
      await shot("ui-plus-menu");
      await driver.back();
      notes.push("+ menu");
      return notes.join("; ");
    });

    if (cfg.chatCopy) await test("chat-copy", async () => {
      const open = await driver.$(byDesc("Close menu"));
      if (await open.isExisting()) await open.click();
      await link("codaq://");
      const box = await waitFor(byId("home-prompt"), 15_000, "home");
      await box.setValue("What is 2 + 2? Reply with one short sentence.");
      await driver.hideKeyboard().catch(() => undefined);
      await (await driver.$(byId("home-build"))).click();
      // The first message must show right away, never the empty "What should we build?" card.
      const empty = `android=new UiSelector().textMatches("What should we build\\?|Plan your app with Codaq")`;
      let promptSeenAt = 0;
      for (const started = Date.now(); Date.now() - started < 8000; ) {
        if (await (await driver.$(empty)).isExisting()) throw new Error("the empty chat card flashed after sending the first message");
        if (!promptSeenAt && (await (await driver.$(byId("chat-prompt"))).isExisting())) promptSeenAt = Date.now() - started;
        await driver.pause(150);
      }
      if (!promptSeenAt) throw new Error("the first message didn't appear");
      await waitFor(byDesc("task-idle turns-1"), 4 * 60_000, "chat reply finished");
      const reply = await waitFor(`//*[@resource-id="chat-reply"]//android.widget.TextView`, 15_000, "reply text");
      // Android draws the Copy / Select all toolbar in a pop-up window; let UiAutomator see it.
      await driver.updateSettings({ enableMultiWindows: true }).catch(() => undefined);
      // The selection toolbar is its own window; match its "Copy" by text or description.
      const copyBtn = `//*[translate(@text,"COPY","copy")="copy" or translate(@content-desc,"COPY","copy")="copy"]`;
      await reply.click();
      await driver.pause(1200);
      if (await (await driver.$(copyBtn)).isExisting()) throw new Error("a single tap opened the copy menu");
      // Press and hold on the first word (the middle of a short line can be empty space).
      const r = { ...(await reply.getLocation()), ...(await reply.getSize()) };
      await driver.execute("mobile: longClickGesture", { x: Math.round(r.x + 40), y: Math.round(r.y + r.height / 2), duration: 1200 });
      await driver.pause(1200);
      await shot("ui-chat-select");
      const copy = await waitFor(copyBtn, 8_000, "Copy in the selection menu");
      await copy.click();
      await driver.pause(800);
      // Android 10+ hides the clipboard from test tools, so prove the copy by pasting it into the chat box.
      const input = await driver.$(`//android.widget.EditText`);
      const ir = { ...(await input.getLocation()), ...(await input.getSize()) };
      await driver.execute("mobile: longClickGesture", { x: Math.round(ir.x + ir.width / 2), y: Math.round(ir.y + 40), duration: 1200 });
      await driver.pause(1000);
      const paste = await waitFor(`//*[translate(@text,"PASTE","paste")="paste" or translate(@content-desc,"PASTE","paste")="paste"]`, 8_000, "Paste in the chat box");
      await paste.click();
      await driver.pause(800);
      const clip = (await input.getText()).trim();
      await shot("ui-chat-pasted");
      if (!clip || /ask for a change/i.test(clip)) throw new Error("nothing was pasted, so nothing was copied");
      await input.clearValue().catch(() => undefined);
      await driver.hideKeyboard().catch(() => undefined);
      // Your own message is selectable too.
      const prompt = await driver.$(byId("chat-prompt"));
      const pr = { ...(await prompt.getLocation()), ...(await prompt.getSize()) };
      await driver.execute("mobile: longClickGesture", { x: Math.round(pr.x + 40), y: Math.round(pr.y + 20), duration: 1200 });
      await driver.pause(1000);
      const promptCopy = await (await driver.$(copyBtn)).isExisting();
      await shot("ui-chat-select-prompt");
      await driver.back().catch(() => undefined);
      await driver.updateSettings({ enableMultiWindows: false }).catch(() => undefined);
      await link("codaq://");
      return `no empty-card flash, prompt shown in ${promptSeenAt}ms; copied "${clip.slice(0, 60)}"${promptCopy ? "; prompt bubble selectable" : "; prompt bubble: no Copy menu"}`;
    });

    if (!cfg.skipBuild) await test("build-with-drop-and-background", async () => {
      await (await waitFor(byId("home-prompt"), 10_000)).setValue(cfg.prompt);
      await driver.hideKeyboard().catch(() => undefined);
      await (await driver.$(byId("home-build"))).click();
      await waitFor(byDesc("task-stage-generating"), 120_000, "task generating");
      await driver.pause(4000);
      await shot("task-running");
      // Drop the connection like the OS does; the server keeps working on the old one.
      // The app now picks a running task back up in about a second, so the "reconnecting" state
      // can come and go between two polls: either it is seen, or the recovery counter moves.
      const recoveredBefore = Number(((await (await driver.$(byId("diag-recoveries"))).getAttribute("content-desc")) ?? "").replace(/\D+/g, "")) || 0;
      await (await driver.$(byId("diag-drop"))).click();
      const recovery = await Promise.any([
        waitFor(byDesc("task-stage-reconnecting"), 20_000, "reconnecting state").then(() => "reconnecting shown"),
        waitFor(byDesc(`diag-recoveries-${recoveredBefore + 1}`), 20_000, "task picked back up").then(() => "picked back up"),
      ]).catch(() => {
        throw new Error("after the drop the app neither showed reconnecting nor picked the task back up within 20s");
      });
      log("after drop:", recovery);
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
      // After switching back from Preview, Android takes a moment to put the chat back in the
      // accessibility tree (the screen already shows it), so wait for it instead of counting at once.
      await waitFor(`android=new UiSelector().descriptionStartsWith("turn-")`, 10_000, "saved turn in the chat").catch(() => undefined);
      const turns = await driver.$$(`android=new UiSelector().descriptionStartsWith("turn-")`);
      if (turns.length === 1) {
        // "Copy · more ›": more shows the credits used (and time).
        await (await waitFor(byId("reply-more"), 10_000, "more under the reply")).click();
        await waitFor(byId("usage-line"), 5_000, "credits used under more");
        await shot("ui-reply-more");
      }
      if (turns.length !== 1) {
        const src = await driver.getPageSource().catch(() => "");
        const descs = [...src.matchAll(/content-desc="([^"]+)"/g)].map((m) => m[1]).filter((d) => /turn|task|chat|diag/i.test(d));
        const ids = [...src.matchAll(/resource-id="([^"]+)"/g)].map((m) => m[1]).filter((d) => /turn|chat|task/i.test(d));
        log("a11y descs:", JSON.stringify(descs.slice(0, 30)));
        log("a11y ids:", JSON.stringify(ids.slice(0, 30)));
        throw new Error(`expected 1 saved turn, found ${turns.length}`);
      }
      await shot("task-done-chat");
      return "result appeared after drop + background";
    });

    if (!cfg.skipBuild) await test("background-with-live-socket", async () => {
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
      await (await driver.$(byText("Chat"))).click().catch(() => undefined);
      await driver.pause(1500);
      await shot("ui-chat-dark");
      return "result appeared after 60s in background";
    });

    // Codaq's own dialog (not the grey system box) and the in-app Help & support screen.
    await test("dialog-and-support", async () => {
      const notes = [];
      await link("codaq://projects");
      await waitFor(byText("All your projects."), 15_000, "library");
      const del = await driver.$(`android=new UiSelector().descriptionStartsWith("Delete ")`);
      if (await del.isExisting()) {
        await del.click();
        const title = await waitFor(byId("dialog-title"), 10_000, "Codaq delete dialog");
        if (!/^Delete "/.test(await title.getText())) throw new Error(`dialog title: ${await title.getText()}`);
        await shot("ui-dialog-delete");
        await (await waitFor(byId("dialog-cancel"), 5_000, "Cancel")).click();
        await driver.pause(600);
        if (await (await driver.$(byId("dialog"))).isExisting()) throw new Error("dialog still open after Cancel");
        notes.push("delete dialog opens and cancels");
      } else notes.push("no project to delete (dialog not checked)");
      await link("codaq://support");
      await waitFor(byText("Help & support"), 15_000, "support screen");
      await (await waitFor(byId("support-new"), 10_000, "New request")).click();
      await waitFor(byId("support-subject"), 10_000, "new request form");
      await shot("ui-support-new");
      await driver.back();
      await waitFor(byId("support-new"), 10_000, "back to the list");
      notes.push("support list, new request form and Back");
      return notes.join("; ");
    });
  }
} finally {
  await driver.deleteSession().catch(() => undefined);
}

const failed = results.filter((r) => !r.ok);
log(`SUMMARY ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
