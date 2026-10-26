import { useNetworkState } from "expo-network";
import { WifiOff } from "lucide-react-native";
import { useEffect, useState } from "react";
import { AppState, View } from "react-native";
import { config } from "@/lib/config";
import { useSession } from "@/lib/session";
import { useTheme } from "@/lib/theme";
import { Text } from "./ui";

/** Slow networks (2G/EDGE) can take many seconds for one small request: be patient before saying offline. */
const PROBE_TIMEOUT_MS = 25_000;
const RECHECK_MS = 15_000;

/** Asks Codaq itself. Any HTTP answer (even an error status) means the internet works. */
async function reachesCodaq(): Promise<boolean> {
  try {
    await fetch(`${config.httpApiUrl.replace(/\/$/, "")}/app-config`, { method: "GET", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), headers: { "cache-control": "no-cache" } });
    return true;
  } catch {
    return false;
  }
}

/**
 * Shown under the top bar only when the phone really can't reach Codaq. Android's "validated"
 * signal is often false on slow or metered mobile data (2G/3G) while data works, so a "not
 * reachable" from the OS is confirmed with a real request before the banner appears, and the
 * banner clears as soon as a request gets through. "No connection at all" from the OS is trusted.
 */
export function OfflineBanner() {
  const t = useTheme();
  const net = useNetworkState();
  const { stale } = useSession();
  const noLink = net.isConnected === false;
  const osDoubts = net.isInternetReachable === false;
  const [unreachable, setUnreachable] = useState(false);

  useEffect(() => {
    if (noLink || !osDoubts) return;
    let alive = true;
    const check = async () => {
      const ok = await reachesCodaq();
      if (alive) setUnreachable(!ok);
    };
    void check();
    const timer = setInterval(() => void check(), RECHECK_MS);
    const sub = AppState.addEventListener("change", (s) => s === "active" && void check());
    return () => {
      alive = false;
      clearInterval(timer);
      sub.remove();
    };
  }, [noLink, osDoubts]);

  // `unreachable` only counts while the OS doubts the connection (it is re-probed each time it does).
  const offline = noLink || (osDoubts && unreachable);
  if (!offline && !stale) return null;
  return (
    <View accessibilityRole="alert" accessibilityLiveRegion="polite" testID="offline-banner" style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: `${t.warning}1f`, borderBottomWidth: 1, borderBottomColor: `${t.warning}40` }}>
      <WifiOff size={14} color={t.warning} />
      <Text tone="warning" style={{ flex: 1, fontSize: 13 }}>
        {offline ? "You're offline. Changes will work again when you reconnect." : "Showing saved data. Pull down to refresh."}
      </Text>
    </View>
  );
}
