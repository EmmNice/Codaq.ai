import { useEffect, useMemo, useRef, useState } from "react";
import { Linking, Pressable, StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { buildApp, previewDocument, type FileMap } from "@codaq/core/preview";
import { useTheme } from "@/lib/theme";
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
}: {
  files: FileMap;
  streaming: boolean;
  /** Build/runtime problems once the agent has finished (used for the automatic fix). */
  onProblems?: (problems: string[]) => void;
  onFix: (problems: string[]) => void;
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
        html: previewDocument(build, { reportErrors: !streaming, quietErrors: streaming }),
        buildErrors: build.errors.map((e) => `${e.file}: ${e.message}`),
      });
    }, 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `signature` stands for `files`
  }, [signature, streaming, nonce, hasFiles]);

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

  if (!hasFiles || !doc) {
    return (
      <View style={[styles.empty, { backgroundColor: t.bg }]}>
        <Text tone="muted">{hasFiles ? "Building preview…" : "Your app will appear here."}</Text>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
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
      <View style={[styles.bar, { borderColor: t.lineSoft, backgroundColor: t.card }]}>
        {problems.length && !streaming ? (
          <>
            <Text tone="danger" numberOfLines={2} style={{ flex: 1, fontSize: 13 }}>
              {problems[0]}
            </Text>
            <Button title="Fix with AI" onPress={() => onFix(problems)} style={{ minHeight: 36 }} />
          </>
        ) : (
          <>
            <Text tone="muted" style={{ flex: 1, fontSize: 12 }}>
              {streaming ? "Updating as Codaq writes…" : "Preview · sandboxed"}
            </Text>
            <Pressable accessibilityRole="button" onPress={() => setNonce((n) => n + 1)} hitSlop={8}>
              <Text tone="pink" style={{ fontSize: 13, fontWeight: "600" }}>
                Reload
              </Text>
            </Pressable>
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  bar: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 10, borderTopWidth: 1 },
});
