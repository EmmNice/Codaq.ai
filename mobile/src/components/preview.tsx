import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Monitor, RefreshCw, Wand2 } from "lucide-react-native";
import { Linking, Pressable, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { buildApp, previewDocument, withBadge, type FileMap } from "@codaq/core/preview";
import { radius, useTheme } from "@/lib/theme";
import { Button, Text } from "./ui";

/**
 * Live preview: the same in-device build the web editor runs (@codaq/core/preview — Sucrase
 * transpiles the project, npm imports load from esm.sh), rendered in a WebView. The page's
 * runtime reports errors with `parent.postMessage`; at the top level that is the WebView's own
 * window, so an injected listener forwards those events to React Native. The WebView never
 * receives Codaq tokens, and links that leave the page open in the system browser.
 */
export const BRIDGE = `
window.addEventListener("message", function (e) {
  var d = e.data;
  if (d && d.source === "codaq-preview" && window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(d));
});
true;`;

export function Preview({
  files,
  streaming,
  onProblems,
  onFix,
  badge = true,
}: {
  files: FileMap;
  streaming: boolean;
  /** Build/runtime problems once the agent has finished (used for the automatic fix). */
  onProblems?: (problems: string[]) => void;
  onFix: (problems: string[]) => void;
  /** Show the "Made with Codaq" badge, as the published app will (off when a paid plan hides it). */
  badge?: boolean;
}) {
  const t = useTheme();
  const [doc, setDoc] = useState<{ html: string; buildErrors: string[] } | null>(null);
  const [runtimeErrors, setRuntimeErrors] = useState<string[]>([]);
  const [nonce, setNonce] = useState(0);
  const signature = useMemo(() => JSON.stringify(files), [files]);
  const hasFiles = Object.keys(files).length > 0;
  const onProblemsRef = useRef(onProblems);
  useEffect(() => {
    onProblemsRef.current = onProblems;
  }, [onProblems]);

  // Rebuild (debounced) whenever the complete files change, including while the agent writes.
  useEffect(() => {
    if (!hasFiles) return;
    const timer = setTimeout(() => {
      const build = buildApp(files, "preview", { streaming });
      setRuntimeErrors([]);
      setDoc({
        html: (() => {
          const html = previewDocument(build, { reportErrors: !streaming, quietErrors: streaming });
          return badge ? withBadge(html) : html;
        })(),
        buildErrors: build.errors.map((e) => `${e.file}: ${e.message}`),
      });
    }, 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `signature` stands for `files`
  }, [signature, streaming, nonce, hasFiles, badge]);

  const problems = useMemo(() => [...(doc?.buildErrors ?? []), ...runtimeErrors], [doc, runtimeErrors]);
  useEffect(() => {
    if (!streaming && problems.length) onProblemsRef.current?.(problems);
  }, [problems, streaming]);

  const onMessage = (e: WebViewMessageEvent) => {
    try {
      const d = JSON.parse(e.nativeEvent.data) as { source?: string; type?: string; message?: string };
      if (d.source !== "codaq-preview" || !["error", "blank"].includes(d.type ?? "") || !d.message) return;
      const message = d.message;
      setRuntimeErrors((errs) => (errs.length >= 5 || errs.includes(message) ? errs : [...errs, message]));
    } catch {
      /* not ours */
    }
  };

  const busy = !hasFiles || !doc;
  return (
    <View style={{ flex: 1, backgroundColor: t.obsidian }}>
      {/* Toolbar: reload + address pill (the web also offers viewport sizes; a phone is the viewport). */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, borderBottomWidth: 1, borderBottomColor: t.lineSoft, paddingHorizontal: 8, paddingVertical: 6 }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Reload preview" onPress={() => setNonce((n) => n + 1)} hitSlop={6} style={{ padding: 6, borderRadius: radius.lg }}>
          <RefreshCw size={14} color={t.slate2} />
        </Pressable>
        <View style={{ flex: 1, borderRadius: 6, backgroundColor: t.charcoal, paddingHorizontal: 10, paddingVertical: 4 }}>
          <Text tone="slate" mono numberOfLines={1} style={{ fontSize: 11 }}>{streaming ? "preview · updating as Codaq writes" : "preview · sandboxed"}</Text>
        </View>
      </View>
      {busy ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 32, backgroundColor: t.obsidian }}>
          <Monitor size={32} color={t.line} />
          <Text tone="slate" style={{ marginTop: 12, fontSize: 14, textAlign: "center" }}>{hasFiles ? "Building preview…" : "Your app will appear here."}</Text>
        </View>
      ) : (
        <WebView
          key={`${nonce}:${doc.html.length}`}
          source={{ html: doc.html }}
          originWhitelist={["*"]}
          injectedJavaScriptBeforeContentLoaded={BRIDGE}
          onMessage={onMessage}
          incognito
          setSupportMultipleWindows={false}
          allowsBackForwardNavigationGestures={false}
          onShouldStartLoadWithRequest={(req) => {
            if (!req.isTopFrame || req.url.startsWith("about:") || req.url.startsWith("data:")) return true;
            if (/^https?:/i.test(req.url)) void Linking.openURL(req.url);
            return false;
          }}
          style={{ flex: 1, backgroundColor: "#ffffff" }}
        />
      )}
      {!busy && problems.length && !streaming ? (
        <View accessibilityRole="alert" style={{ borderTopWidth: 1, borderTopColor: `${t.danger}4d`, backgroundColor: `${t.danger}14`, paddingHorizontal: 12, paddingVertical: 10, gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <AlertTriangle size={16} color={t.danger} />
            <Text weight="500" style={{ flex: 1, fontSize: 13, color: t.danger }}>{problems.length === 1 ? "1 problem" : `${problems.length} problems`} in the preview</Text>
            <Button title="Fix with AI" icon={<Wand2 size={14} color="#fff" />} onPress={() => onFix(problems)} style={{ minHeight: 32, paddingVertical: 4, paddingHorizontal: 12 }} textStyle={{ fontSize: 12 }} />
          </View>
          <Text mono numberOfLines={3} style={{ fontSize: 11 }}>{problems[0]}</Text>
        </View>
      ) : null}
    </View>
  );
}
