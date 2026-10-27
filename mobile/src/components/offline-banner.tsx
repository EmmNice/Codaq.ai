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

/**
 * Asks Codaq itself. Any HTTP answer (even an error status) means the internet works.
 * AbortController + setTimeout, not AbortSignal.timeout: Hermes doesn't always have it, and its
 * absence made every probe "fail" at once (the false "You're offline" banner).
 */
async function reachesCodaq(): Promise<boolean> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), PROBE_TIMEOUT_MS);
  try {
    await fetch(`${config.httpApiUrl.replace(/\/$/, "")}/app-config`, { method: "GET", signal: ctl.signal, headers: { "cache-control": "no-cache" } });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Failed probes in a row before the banner shows (one slow request on mobile data isn't "offline"). */
const FAILS_TO_SHOW = 2;

/**
 * Shown under the top bar only when the phone really can't reach Codaq. The OS signals (Android's
 * "validated", and even "connected" on some VPN/dual-SIM phones) are often wrong while data works,
 * so they only trigger checks: the banner appears after real requests to Codaq fail twice in a
 * row, and clears as soon as one gets through.
 */
export function OfflineBanner() {
  const t = useTheme();
  const net = useNetworkState();
  const { stale } = useSession();
  const osDoubts = net.isConnected === false || net.isInternetReachable === false;
  const [fails, setFails] = useState(0);

  useEffect(() => {
    if (!osDoubts) return;
    let alive = true;
    const check = async () => {
      const ok = await reachesCodaq();
      if (alive) setFails((n) => (ok ? 0 : n + 1));
    };
    void check();
    const timer = setInterval(() => void check(), RECHECK_MS);
    const sub = AppState.addEventListener("change", (s) => s === "active" && void check());
    return () => {
      alive = false;
      clearInterval(timer);
      sub.remove();
      setFails(0); // the next doubt starts a fresh count

    };
  }, [osDoubts]);

  const offline = osDoubts && fails >= FAILS_TO_SHOW;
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
