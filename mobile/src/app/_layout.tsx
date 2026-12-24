import { Geist_400Regular, Geist_500Medium, Geist_600SemiBold, Geist_700Bold } from "@expo-google-fonts/geist";
import { GeistMono_400Regular } from "@expo-google-fonts/geist-mono";
import { Nunito_800ExtraBold } from "@expo-google-fonts/nunito";
import { useFonts } from "expo-font";
import { Stack, type ErrorBoundaryProps } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import * as Updates from "expo-updates";
import { AlertTriangle } from "lucide-react-native";
import { useEffect } from "react";
import { Linking, Platform, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { DialogHost } from "@/components/dialog";
import { LogoMark } from "@/components/logo";
import { ShellProvider } from "@/components/sidebar";
import { Button, Text } from "@/components/ui";
import { appVersion, startAppConfig, useAppConfig, versionLess } from "@/lib/app-config";
import { hardwareKind } from "@/lib/device";
import { userMessage } from "@/lib/errors";
import { SessionProvider, useSession } from "@/lib/session";
import { palettes, useAppScheme, useTheme } from "@/lib/theme";

// Which JS is running (shipped in the build, or an OTA update). Goes to logcat / the iOS log:
// support and the device tests read it. No user data.
console.log(`[codaq] js=${Updates.isEmbeddedLaunch ? "embedded" : Updates.updateId} channel=${Updates.channel ?? "-"} runtime=${Updates.runtimeVersion ?? "-"}`);

void SplashScreen.preventAutoHideAsync().catch(() => undefined);
// Plans, limits, providers, switches and the minimum app version from the server (lib/app-config.ts).
void startAppConfig();

// Phones stay portrait; tablets and foldables rotate (the native config allows all orientations,
// and Android 16 ignores orientation locks on large screens anyway). Every screen also adapts to
// its window size (lib/device.ts), so a refused lock still looks right.
const ORIENTATION = hardwareKind() === "phone" ? "portrait_up" : "default";
console.log(`[codaq] device=${hardwareKind()}`);

/**
 * Any render error lands here instead of closing the app (release builds have no red screen).
 * Styled like the web's error page: "This page couldn't load · Reload / Back".
 */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, justifyContent: "center", padding: 32, gap: 12, backgroundColor: t.obsidian }}>
      <AlertTriangle size={32} color={t.white} />
      <Text tone="white" weight="500" style={{ fontSize: 24 }}>This page couldn&apos;t load</Text>
      <Text testID="error-boundary" style={{ fontSize: 15 }}>{userMessage(error)}</Text>
      <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
        <Button title="Reload" variant="invert" onPress={() => void retry()} />
      </View>
    </View>
  );
}

function Loading() {
  const t = palettes[useAppScheme()];
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: t.obsidian }}>
      <LogoMark size={48} />
    </View>
  );
}

/** Shown when the server no longer supports this app version (GET /app-config mobile.minVersion). */
function UpdateRequired() {
  const t = palettes[useAppScheme()];
  const store = Platform.OS === "android" ? "market://details?id=ai.codaq.app" : "itms-apps://itunes.apple.com/app/codaq";
  const web = Platform.OS === "android" ? "https://play.google.com/store/apps/details?id=ai.codaq.app" : "https://apps.apple.com/search?term=codaq";
  return (
    <View style={{ flex: 1, justifyContent: "center", padding: 32, gap: 12, backgroundColor: t.obsidian }}>
      <LogoMark size={40} />
      <Text tone="white" weight="600" style={{ fontSize: 24, marginTop: 8 }}>Update Codaq to continue</Text>
      <Text style={{ fontSize: 15, lineHeight: 22 }}>This version of the app is no longer supported. Install the latest version to keep building.</Text>
      <View style={{ flexDirection: "row", marginTop: 8 }}>
        <Button title="Update" onPress={() => void Linking.openURL(store).catch(() => Linking.openURL(web))} />
      </View>
    </View>
  );
}

function RootStack() {
  const { status } = useSession();
  const { mobile } = useAppConfig();
  const scheme = useAppScheme();
  const t = palettes[scheme];
  if (status === "loading") return <Loading />;
  if (versionLess(appVersion, mobile.minVersion)) return <UpdateRequired />;
  const signedIn = status === "signedIn";
  return (
    <>
      {/* Auth screens are always light (like the web's public pages); the app follows the theme. */}
      <StatusBar style={signedIn && scheme === "dark" ? "light" : "dark"} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: signedIn ? t.obsidian : palettes.light.obsidian }, animation: "slide_from_right", orientation: ORIENTATION }}>
        <Stack.Protected guard={signedIn}>
          <Stack.Screen name="index" />
          <Stack.Screen name="projects" />
          <Stack.Screen name="project/[id]" />
          <Stack.Screen name="settings/index" />
          <Stack.Screen name="settings/[section]" />
          <Stack.Screen name="import" />
          <Stack.Screen name="deployments" />
          <Stack.Screen name="integrations" />
          <Stack.Screen name="workspaces" />
          <Stack.Screen name="plans" />
          <Stack.Screen name="support" />
        </Stack.Protected>
        <Stack.Screen name="diagnostics" options={{ headerShown: true, title: "Diagnostics" }} />
        <Stack.Screen name="oauth-return" options={{ animation: "none" }} />
        <Stack.Protected guard={!signedIn}>
          <Stack.Screen name="sign-in" />
          <Stack.Screen name="sign-up" />
          <Stack.Screen name="forgot-password" />
        </Stack.Protected>
      </Stack>
    </>
  );
}

export default function RootLayout() {
  const [loaded, fontError] = useFonts({ Geist_400Regular, Geist_500Medium, Geist_600SemiBold, Geist_700Bold, GeistMono_400Regular, Nunito_800ExtraBold });
  const ready = loaded || Boolean(fontError); // never block the app on a font
  useEffect(() => {
    if (ready) void SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);
  if (!ready) return null;
  return (
    <SafeAreaProvider>
      <SessionProvider>
        <ShellProvider>
          <RootStack />
          <DialogHost />
        </ShellProvider>
      </SessionProvider>
    </SafeAreaProvider>
  );
}
