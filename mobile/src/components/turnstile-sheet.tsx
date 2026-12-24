import { Modal, Pressable, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { Text } from "@/components/ui";
import { config } from "@/lib/config";
import { radius, useTheme } from "@/lib/theme";

/**
 * Cloudflare Turnstile in a WebView, shown only when the server asks for it on a high-risk sign-up.
 * The page is loaded with the website's origin as its base URL, so the same Turnstile site key
 * (allowed hostname = the Codaq site) works in the app and on the web.
 */
const page = (siteKey: string) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=go&render=explicit" async defer></script>
<style>html,body{margin:0;background:transparent;display:flex;justify-content:center;align-items:center;min-height:100%}</style></head>
<body><div id="t"></div><script>
function send(m){window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify(m))}
function go(){turnstile.render('#t',{sitekey:${JSON.stringify(siteKey)},action:'signup',theme:'dark',callback:function(t){send({token:t})},'error-callback':function(){send({error:true})}})}
</script></body></html>`;

export function TurnstileSheet({ siteKey, onToken, onClose }: { siteKey: string; onToken: (t: string) => void; onClose: () => void }) {
  const t = useTheme();
  const onMessage = (e: WebViewMessageEvent) => {
    try {
      const d = JSON.parse(e.nativeEvent.data) as { token?: string };
      if (typeof d.token === "string" && d.token) onToken(d.token);
    } catch {
      // ignore anything that isn't ours
    }
  };
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "center", padding: 20 }}>
        <View style={{ borderRadius: radius["2xl"], borderWidth: 1, borderColor: t.line, backgroundColor: t.charcoal, padding: 20, gap: 8 }}>
          <Text tone="white" weight="600" style={{ fontSize: 15, textAlign: "center" }}>One quick check</Text>
          <Text tone="slate" style={{ fontSize: 13, textAlign: "center" }}>We see a lot of sign-ups from your network right now. This keeps fake accounts out.</Text>
          <View style={{ height: 80 }}>
            <WebView
              source={{ html: page(siteKey), baseUrl: config.siteUrl }}
              originWhitelist={["https://*"]}
              onMessage={onMessage}
              javaScriptEnabled
              setSupportMultipleWindows={false}
              style={{ backgroundColor: "transparent" }}
            />
          </View>
          <Pressable accessibilityRole="button" onPress={onClose} style={{ alignSelf: "center", padding: 8 }}>
            <Text tone="slate" style={{ fontSize: 13, textDecorationLine: "underline" }}>Cancel</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}
