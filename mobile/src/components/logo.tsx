import { useId } from "react";
import { View, type ViewStyle } from "react-native";
import Svg, { Defs, G, LinearGradient, Path, RadialGradient, Stop } from "react-native-svg";
import { fonts, useTheme } from "@/lib/theme";
import { Text } from "./ui";

/**
 * The Codaq mark, path-for-path from packages/ui/src/logo.tsx (chamfered ribbon "C", folded
 * facets, four-point sparkle). The web's glow filter isn't available in react-native-svg; the
 * web also draws it without glow on the auth card and in headers.
 */
export function LogoMark({ size = 28, style }: { size?: number; style?: ViewStyle }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  return (
    <View style={style} accessibilityRole="image" accessibilityLabel="Codaq">
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <Defs>
          <LinearGradient id={`f${id}`} x1="15" y1="10" x2="85" y2="90" gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor="#FF5BE6" />
            <Stop offset="0.5" stopColor="#FF13F0" />
            <Stop offset="1" stopColor="#D10FC4" />
          </LinearGradient>
          <LinearGradient id={`d${id}`} x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor="#5A0057" stopOpacity="0.85" />
            <Stop offset="1" stopColor="#FF13F0" stopOpacity="0" />
          </LinearGradient>
          <RadialGradient id={`s${id}`} cx="0.5" cy="0.5" r="0.6">
            <Stop offset="0" stopColor="#FF9AF5" />
            <Stop offset="1" stopColor="#FF13F0" />
          </RadialGradient>
        </Defs>
        <G>
          <Path d="M74 30 L60 18.5 H40 L22.5 32 V68 L40 81.5 H60 L74 70" fill="none" stroke={`url(#f${id})`} strokeWidth={15} strokeLinecap="round" strokeLinejoin="round" />
          <Path d="M60 18.5 L74 30" stroke={`url(#d${id})`} strokeWidth={15} strokeLinecap="round" opacity={0.9} />
          <Path d="M60 81.5 L74 70" stroke={`url(#d${id})`} strokeWidth={15} strokeLinecap="round" opacity={0.9} />
          <Path d="M30 34 V66" stroke="#000" strokeOpacity={0.28} strokeWidth={3} strokeLinecap="round" />
          <Path d="M47 33 C48.2 44.5 51.5 48.4 62 50 C51.5 51.6 48.2 55.5 47 67 C45.8 55.5 42.5 51.6 32 50 C42.5 48.4 45.8 44.5 47 33 Z" fill={`url(#s${id})`} />
        </G>
      </Svg>
    </View>
  );
}

/** "Codaq.ai" in the Nunito ExtraBold wordmark, ".ai" in pink (packages/ui Wordmark). */
export function Wordmark({ size = 20 }: { size?: number }) {
  const t = useTheme();
  return (
    <Text style={{ fontFamily: fonts.wordmark, fontSize: size, letterSpacing: -0.3, color: t.white }}>
      Codaq<Text style={{ fontFamily: fonts.wordmark, fontSize: size, color: t.pink }}>.ai</Text>
    </Text>
  );
}

/** Mark + wordmark, like the web header's <Logo markClassName="size-7" textClassName="text-xl" />. */
export function Logo({ markSize = 28, textSize = 20 }: { markSize?: number; textSize?: number }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <LogoMark size={markSize} />
      <Wordmark size={textSize} />
    </View>
  );
}
