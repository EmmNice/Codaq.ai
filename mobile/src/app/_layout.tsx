import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { Center, Spinner } from "@/components/ui";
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
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        <Stack.Screen name="sign-up" options={{ title: "Create account" }} />
        <Stack.Screen name="forgot-password" options={{ title: "Reset password" }} />
      </Stack.Protected>
    </Stack>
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
