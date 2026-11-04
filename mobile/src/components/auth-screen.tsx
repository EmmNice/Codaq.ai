import { ChevronLeft, LifeBuoy, Mail } from "lucide-react-native";
import * as WebBrowser from "expo-web-browser";
import { useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, Path, RadialGradient, Rect, Stop } from "react-native-svg";
import { config } from "@/lib/config";
import { SchemeContext, palettes, radius } from "@/lib/theme";
import { Logo, LogoMark } from "./logo";
import { Text } from "./ui";

/**
 * Port of apps/web/src/components/auth/auth-shell.tsx. Sign-in, sign-up and reset always use the
 * light design, like the web's public pages: a soft page with a pink glow, the Codaq.ai logo on
 * top, and a centred white card with the mark, title, content and a footer.
 */
const t = palettes.light;

export function AuthScreen({
  title,
  subtitle,
  children,
  footer,
  top,
  back,
}: {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  top?: ReactNode;
  back?: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <SchemeContext.Provider value="light">
      <View style={{ flex: 1, backgroundColor: t.obsidian }}>
        {/* bg-pink/10 blur-[140px] blob behind the header */}
        <Svg style={{ position: "absolute", top: -260, left: -200, right: -200, height: 700 }} width="100%" height={700} pointerEvents="none">
          <Defs>
            <RadialGradient id="glow" cx="50%" cy="50%" r="50%">
              <Stop offset="0" stopColor="#ff13f0" stopOpacity="0.16" />
              <Stop offset="1" stopColor="#ff13f0" stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#glow)" />
        </Svg>
        <SafeAreaView style={{ flex: 1 }} edges={["top"]}>
          <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
            <ScrollView contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 16, paddingBottom: 88 + insets.bottom }} keyboardShouldPersistTaps="handled">
              <View style={{ paddingHorizontal: 4, paddingVertical: 14 }}>
                <Logo markSize={28} textSize={20} />
              </View>
              <View
                style={{
                  marginTop: 16,
                  backgroundColor: t.charcoal,
                  borderRadius: radius["3xl"],
                  borderWidth: 1,
                  borderColor: t.line,
                  paddingHorizontal: 24,
                  paddingTop: 32,
                  paddingBottom: 24,
                  shadowColor: "#000",
                  shadowOpacity: 0.12,
                  shadowRadius: 24,
                  shadowOffset: { width: 0, height: 12 },
                  elevation: 6,
                }}
              >
                {back ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={back} hitSlop={8} style={{ position: "absolute", top: 16, left: 16, padding: 8, borderRadius: radius.xl }}>
                    <ChevronLeft size={20} color={t.white} />
                  </Pressable>
                ) : null}
                <View style={{ alignItems: "center" }}>
                  <LogoMark size={40} />
                </View>
                {top ? <View style={{ marginTop: 16, alignItems: "center" }}>{top}</View> : null}
                <Text tone="white" weight="600" accessibilityRole="header" style={{ marginTop: 16, textAlign: "center", fontSize: 26, lineHeight: 31, letterSpacing: -0.5 }}>
                  {title}
                </Text>
                {subtitle ? (
                  typeof subtitle === "string" ? (
                    <Text tone="slate" style={{ marginTop: 8, textAlign: "center", fontSize: 15, lineHeight: 22 }}>
                      {subtitle}
                    </Text>
                  ) : (
                    <View style={{ marginTop: 8 }}>{subtitle}</View>
                  )
                ) : null}
                <View style={{ marginTop: 24, gap: 16 }}>{children}</View>
                {footer ? (
                  <View style={{ marginTop: 24, borderTopWidth: 1, borderTopColor: t.lineSoft, paddingTop: 20, alignItems: "center" }}>
                    {footer}
                    <Text tone="slate" style={{ marginTop: 12, fontSize: 12, lineHeight: 18, textAlign: "center" }}>
                      By continuing you agree to Codaq&apos;s Terms of Service and Privacy Policy.
                    </Text>
                  </View>
                ) : null}
              </View>
            </ScrollView>
          </KeyboardAvoidingView>
          {/* The web's floating "Help" button (support assistant): trouble signing in is the top support question. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Help"
            onPress={() => void WebBrowser.openBrowserAsync(`${config.siteUrl}/contact`)}
            style={({ pressed }) => ({
              position: "absolute",
              right: 16,
              // Above the gesture bar / 3-button navigation (edge-to-edge draws under it).
              bottom: 16 + insets.bottom,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              backgroundColor: t.pink,
              borderRadius: radius.full,
              paddingHorizontal: 16,
              paddingVertical: 10,
              opacity: pressed ? 0.85 : 1,
              shadowColor: t.pink,
              shadowOpacity: 0.4,
              shadowRadius: 12,
              elevation: 4,
            })}
          >
            <LifeBuoy size={16} color="#fff" />
            <Text weight="500" style={{ color: "#fff", fontSize: 14 }}>
              Help
            </Text>
          </Pressable>
        </SafeAreaView>
      </View>
    </SchemeContext.Provider>
  );
}

/** "New to Codaq? Create an account" style footer line. */
export function FooterLink({ text, link, onPress }: { text: string; link: string; onPress: () => void }) {
  // A separate touch target (not a nested span) so the link is easy to hit and to find.
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", alignItems: "center", gap: 4 }}>
      <Text tone="slate" style={{ fontSize: 14 }}>{text}</Text>
      <Pressable accessibilityRole="link" onPress={onPress} hitSlop={8}>
        <Text tone="pink" weight="500" style={{ fontSize: 14 }}>{link}</Text>
      </Pressable>
    </View>
  );
}

// ── "Continue with Google / Email / GitHub / X / Apple" ──────────────────────────────────────
type Provider = "google" | "github" | "x" | "apple";
const PROVIDERS: { id: Provider; label: string }[] = [
  { id: "google", label: "Google" },
  { id: "github", label: "GitHub" },
  { id: "x", label: "X" },
  { id: "apple", label: "Apple" },
];

function GoogleG() {
  return (
    <Svg viewBox="0 0 48 48" width={20} height={20}>
      <Path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <Path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <Path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <Path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </Svg>
  );
}

function ProviderIcon({ id }: { id: Provider }) {
  const c = t.white;
  if (id === "github")
    return (
      <Svg viewBox="0 0 24 24" width={20} height={20}>
        <Path fill={c} d="M12 .3a12 12 0 0 0-3.8 23.38c.6.12.83-.26.83-.57v-2.04c-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.33-1.76-1.33-1.76-1.09-.74.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.5 1 .1-.78.42-1.31.76-1.61-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.14-.3-.54-1.52.1-3.18 0 0 1-.32 3.3 1.23a11.5 11.5 0 0 1 6 0C17.3 4.95 18.3 5.27 18.3 5.27c.65 1.66.24 2.88.12 3.18.77.84 1.23 1.91 1.23 3.22 0 4.61-2.81 5.62-5.48 5.92.43.37.82 1.1.82 2.22v3.29c0 .32.21.7.83.57A12 12 0 0 0 12 .3" />
      </Svg>
    );
  if (id === "x")
    return (
      <Svg viewBox="0 0 24 24" width={18} height={18}>
        <Path fill={c} d="M18.9 1.15h3.68l-8.04 9.19L24 22.85h-7.4l-5.8-7.58-6.64 7.58H.48l8.6-9.83L0 1.15h7.59l5.24 6.93 6.07-6.93zm-1.29 19.5h2.04L6.48 3.24H4.3l13.31 17.41z" />
      </Svg>
    );
  if (id === "apple")
    return (
      <Svg viewBox="0 0 24 24" width={20} height={20}>
        <Path fill={c} d="M16.37 1.43c0 1.14-.42 2.2-1.12 2.98-.84.93-2.2 1.65-3.3 1.56-.14-1.1.41-2.26 1.08-3 .76-.85 2.08-1.5 3.34-1.54zM20.5 17.1c-.55 1.27-.82 1.84-1.53 2.96-1 1.56-2.4 3.5-4.13 3.51-1.54.02-1.94-1-4.03-.99-2.1.01-2.53 1.01-4.07 1-1.73-.02-3.06-1.77-4.06-3.33C-.12 15.88-.42 10.73 1.34 8.03c1.25-1.92 3.22-3.04 5.08-3.04 1.89 0 3.08 1.04 4.64 1.04 1.52 0 2.44-1.04 4.62-1.04 1.65 0 3.4.9 4.65 2.45-4.08 2.24-3.42 8.07.17 9.66z" />
      </Svg>
    );
  return <GoogleG />;
}

function ProviderButton({ icon, label, onPress }: { icon: ReactNode; label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 50,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 12,
        borderRadius: radius.xl,
        borderWidth: 1,
        borderColor: pressed ? `${t.slate}80` : t.line,
        backgroundColor: pressed ? t.fill : "rgba(246,246,248,0.4)",
        paddingHorizontal: 16,
        paddingVertical: 12,
      })}
    >
      {icon}
      <Text tone="white" weight="500" style={{ fontSize: 15 }}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * Same behaviour as the web's AuthOptions: Google and Email, "View more options" adds GitHub, X
 * and Apple. Social sign-in isn't connected on the platform yet (the Cognito pool has no identity
 * providers), so those buttons show the web's "coming soon" note instead of pretending to work.
 */
export function AuthOptions({ onEmail }: { onEmail: () => void }) {
  const [more, setMore] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const social = (label: string) => () => setNotice(`${label} sign-in is coming soon. Use email for now; you can connect ${label} to the same account later.`);
  return (
    <View style={{ gap: 12 }}>
      <ProviderButton icon={<GoogleG />} label="Continue with Google" onPress={social("Google")} />
      <ProviderButton icon={<Mail size={20} color={t.white} />} label="Continue with Email" onPress={onEmail} />
      {more
        ? PROVIDERS.slice(1).map((p) => <ProviderButton key={p.id} icon={<ProviderIcon id={p.id} />} label={`Continue with ${p.label}`} onPress={social(p.label)} />)
        : null}
      {notice ? (
        <View accessibilityLiveRegion="polite" style={{ borderRadius: radius.lg, backgroundColor: t.fill, paddingHorizontal: 12, paddingVertical: 8 }}>
          <Text style={{ fontSize: 12, textAlign: "center", lineHeight: 17 }}>{notice}</Text>
        </View>
      ) : null}
      <Pressable accessibilityRole="button" onPress={() => setMore((v) => !v)} accessibilityState={{ expanded: more }} style={{ paddingTop: 4 }}>
        <Text tone="pink" weight="500" style={{ fontSize: 14, textAlign: "center" }}>
          {more ? "View less options" : "View more options"}
        </Text>
      </Pressable>
    </View>
  );
}
