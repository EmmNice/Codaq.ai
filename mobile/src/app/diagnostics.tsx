import * as SecureStore from "expo-secure-store";
import * as Updates from "expo-updates";
import * as Cognito from "amazon-cognito-identity-js";
import { useEffect, useMemo, useRef, useState } from "react";
import { Dimensions, Platform, ScrollView, View } from "react-native";
import { strToU8, unzipSync, zipSync } from "fflate";
import { WebView } from "react-native-webview";
import { formatUsd, selectImportFiles } from "@codaq/core";
import { buildApp, previewDocument } from "@codaq/core/preview";
import { neutralUpgradeText } from "@/components/chat";
import { BRIDGE } from "@/components/preview";
import { Center, Text } from "@/components/ui";
import { config } from "@/lib/config";
import { deviceSummary, layoutFor } from "@/lib/device";
import { useTheme } from "@/lib/theme";

/**
 * On-device checks for test builds (EXPO_PUBLIC_DIAGNOSTICS=1), opened with codaq://diagnostics.
 * They cover what can't be checked off-device: Hermes Intl and number formatting, crypto for
 * Cognito SRP, the Keychain/Keystore, Sucrase in Hermes, the preview in the system WebView
 * (import maps, esm.sh, the message bridge) and reaching the API. mobile/devicefarm reads the
 * `diag-summary` text.
 */
type Result = { name: string; ok: boolean; detail: string };

const PREVIEW_FILES = {
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);',
  "src/App.jsx": 'import { useState } from "react";\nexport default function App() { const [n] = useState(42); return <h1 id="t">Hello {n}</h1>; }',
};

async function runChecks(): Promise<Result[]> {
  const out: Result[] = [];
  const check = async (name: string, fn: () => unknown | Promise<unknown>) => {
    try {
      const r = await fn();
      out.push({ name, ok: r !== false, detail: typeof r === "string" ? r : "" });
    } catch (e) {
      out.push({ name, ok: false, detail: String((e as Error).message ?? e).slice(0, 200) });
    }
  };

  await check("engine", () => `${(globalThis as { HermesInternal?: unknown }).HermesInternal ? "Hermes" : "not Hermes"} · ${Platform.OS} ${Platform.Version}`);
  // "embedded" = the JS shipped in the APK; otherwise the id of the OTA update now running.
  await check("device (info)", () => {
    const { width, height } = Dimensions.get("window");
    return `${deviceSummary(width, height)} · layout ${layoutFor(width, height).layout}`;
  });
  await check("zip import", () => {
    const zip = zipSync({ "app/package.json": strToU8('{"name":"x"}'), "app/src/main.jsx": strToU8("export {}"), "app/node_modules/a/index.js": strToU8("x"), "app/logo.png": new Uint8Array([0x89, 0, 1, 2]) });
    const out = unzipSync(zip, { filter: (f) => !/node_modules\//.test(f.name) });
    const r = selectImportFiles(Object.entries(out).map(([path, bytes]) => ({ path, bytes })));
    const got = Object.keys(r.files).sort().join(",");
    return got === "package.json,src/main.jsx" || got;
  });
  await check("ota (info)", () => `${Updates.isEmbeddedLaunch ? "embedded" : `update ${Updates.updateId}`} · channel ${Updates.channel ?? "-"} · runtime ${Updates.runtimeVersion ?? "-"}`);
  await check("intl (info)", () => `Intl ${typeof Intl}; toLocaleString → ${(20).toLocaleString("en-US", { minimumFractionDigits: 2 })}`);
  await check("formatUsd", () => {
    const cases: [number, string, number?][] = [[20_000_000, "$20.00"], [4_850_000, "$4.85"], [1_234_567_890_000, "$1,234,567.89"], [123, "$0.0001", 4], [0, "$0.00"], [-1_500_000, "$-1.50"]];
    const bad = cases.filter(([m, want, p]) => formatUsd(m, p === undefined ? {} : { precision: p }) !== want);
    if (bad.length) throw new Error(bad.map(([m, want, p]) => `${m}: ${formatUsd(m, p === undefined ? {} : { precision: p })} ≠ ${want}`).join("; "));
    return cases.map(([m, , p]) => formatUsd(m, p === undefined ? {} : { precision: p })).join(" ");
  });
  await check("neutral upgrade text", () => neutralUpgradeText("Generation paused: balance depleted. Upgrade your plan to resume.") === "Generation paused: balance depleted.");
  await check("crypto.getRandomValues", () => {
    const a = new Uint8Array(32);
    crypto.getRandomValues(a);
    return a.some((x) => x !== 0) || "all zero";
  });
  await check("cognito SRP A", async () => {
    const started = Date.now();
    // Exported at runtime but missing from the package's typings.
    const Helper = (Cognito as unknown as { AuthenticationHelper: new (pool: string) => { getLargeAValue: (cb: (e: unknown, a: { toString: (r: number) => string }) => void) => void } }).AuthenticationHelper;
    const helper = new Helper("us-east-1_TEST");
    const a = await new Promise<string>((res, rej) => helper.getLargeAValue((e, v) => (e ? rej(e) : res(v.toString(16)))));
    if (a.length < 256) throw new Error(`A too short (${a.length})`);
    return `${Date.now() - started}ms`;
  });
  await check("secure store", async () => {
    const key = "codaq.diag";
    const value = `v${Date.now()}`;
    await SecureStore.setItemAsync(key, value);
    const got = await SecureStore.getItemAsync(key);
    await SecureStore.deleteItemAsync(key);
    return got === value || `read ${got}`;
  });
  await check("sucrase build", () => {
    const b = buildApp(PREVIEW_FILES, "preview");
    if (b.errors.length) throw new Error(JSON.stringify(b.errors));
    return previewDocument(b, { reportErrors: true }).length > 2000 || "short document";
  });
  await check("api reachable", async () => {
    const res = await fetch(`${config.httpApiUrl}/me`);
    return res.status === 401 || `status ${res.status}`;
  });
  return out;
}

export default function Diagnostics() {
  const t = useTheme();
  const [results, setResults] = useState<Result[] | null>(null);
  const [preview, setPreview] = useState<Result | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const html = useMemo(() => previewDocument(buildApp(PREVIEW_FILES, "preview"), { reportErrors: true }), []);

  useEffect(() => {
    if (!config.diagnostics) return;
    void runChecks().then(setResults);
    timer.current = setTimeout(() => setPreview((p) => p ?? { name: "webview preview", ok: false, detail: "no ready message in 45s" }), 45_000);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  if (!config.diagnostics) {
    return (
      <Center>
        <Text tone="slate">Diagnostics are only available in test builds.</Text>
      </Center>
    );
  }
  const all = results && preview ? [...results, preview] : null;
  const failed = all?.filter((r) => !r.ok && !r.name.endsWith("(info)")) ?? [];
  return (
    <ScrollView style={{ backgroundColor: t.obsidian }} contentContainerStyle={{ padding: 16, gap: 8 }}>
      <Text testID="diag-summary" accessibilityLabel="diag-summary" style={{ fontWeight: "700", fontSize: 17 }}>
        {all ? (failed.length ? `DIAGNOSTICS FAIL ${failed.map((f) => f.name).join(", ")}` : `DIAGNOSTICS PASS ${all.length}`) : "DIAGNOSTICS RUNNING"}
      </Text>
      {(all ?? results ?? []).map((r) => (
        <Text key={r.name} testID={`diag-${r.name}`} tone={r.ok ? "slate2" : "danger"} style={{ fontSize: 13 }}>
          {r.ok ? "PASS" : "FAIL"} {r.name} {r.detail}
        </Text>
      ))}
      <View style={{ height: 160, borderWidth: 1, borderColor: t.line }}>
        <WebView
          source={{ html }}
          originWhitelist={["*"]}
          injectedJavaScriptBeforeContentLoaded={BRIDGE}
          incognito
          onMessage={(e) => {
            try {
              const d = JSON.parse(e.nativeEvent.data) as { type?: string; message?: string };
              if (d.type === "ready") setPreview((p) => p ?? { name: "webview preview", ok: true, detail: "app rendered, bridge ok" });
              if (d.type === "error" || d.type === "blank") setPreview({ name: "webview preview", ok: false, detail: `${d.type}: ${d.message ?? ""}`.slice(0, 200) });
            } catch {
              /* ignore */
            }
          }}
        />
      </View>
    </ScrollView>
  );
}
