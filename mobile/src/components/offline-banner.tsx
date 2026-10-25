import { useNetworkState } from "expo-network";
import { WifiOff } from "lucide-react-native";
import { View } from "react-native";
import { useSession } from "@/lib/session";
import { useTheme } from "@/lib/theme";
import { Text } from "./ui";

/**
 * Shown under the top bar while the phone has no internet, or while the app shows the saved
 * copy from the last connection. Uses the OS's validated-connection signal (Android
 * NET_CAPABILITY_VALIDATED), so captive Wi-Fi without internet also counts as offline.
 */
export function OfflineBanner() {
  const t = useTheme();
  const net = useNetworkState();
  const { stale } = useSession();
  const offline = net.isConnected === false || net.isInternetReachable === false;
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
