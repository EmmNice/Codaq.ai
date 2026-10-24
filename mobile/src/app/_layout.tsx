import { Stack, type ErrorBoundaryProps } from "expo-router";
import * as Updates from "expo-updates";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { Button, Center, Spinner, Text } from "@/components/ui";
import { SessionProvider, useSession } from "@/lib/session";
import { useIsDark, useTheme } from "@/lib/theme";

function RootStack() {
  const { status } = useSession();
  const t = useTheme();
  if (status === "loading") {
    return (
      <Center>
        <Spinner />
      </Center>
    );
  }
  const signedIn = status === "signedIn";
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: t.bg },
        headerTintColor: t.text,
        headerShadowVisible: false,
        contentStyle: { backgroundColor: t.bg },
      }}
    >
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="index" options={{ title: "Codaq", headerShown: false }} />
        <Stack.Screen name="project/[id]" options={{ title: "" }} />
        <Stack.Screen name="account" options={{ title: "Account", presentation: "modal" }} />
      </Stack.Protected>
      <Stack.Screen name="diagnostics" options={{ title: "Diagnostics" }} />
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        <Stack.Screen name="sign-up" options={{ title: "Create account" }} />
        <Stack.Screen name="forgot-password" options={{ title: "Reset password" }} />
      </Stack.Protected>
    </Stack>
  );
}

// Which JS is running (shipped in the build, or an OTA update). Goes to logcat / the iOS log:
// support and the device tests read it. No user data.
console.log(`[codaq] js=${Updates.isEmbeddedLaunch ? "embedded" : Updates.updateId} channel=${Updates.channel ?? "-"} runtime=${Updates.runtimeVersion ?? "-"}`);

/**
 * Any render error lands here instead of closing the app (release builds have no red screen;
 * a missing field from an older API deploy crashed the whole app on device, 2026-10-24).
 */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  return (
    <Center>
      <Text style={{ fontSize: 17, fontWeight: "600" }}>Something went wrong</Text>
      <Text tone="muted" style={{ textAlign: "center" }} testID="error-boundary">
        {error.message}
      </Text>
      <Button title="Try again" variant="outline" onPress={() => void retry()} />
    </Center>
  );
}

export default function RootLayout() {
  const dark = useIsDark();
  return (
    <SafeAreaProvider>
      <SessionProvider>
        <StatusBar style={dark ? "light" : "dark"} />
        <RootStack />
      </SessionProvider>
    </SafeAreaProvider>
  );
}
