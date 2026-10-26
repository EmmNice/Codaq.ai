import { Check, ChevronDown, Gauge, KeyRound, Lock, Rocket, Sparkles, Zap } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { firstPlanWith, useAppConfig } from "@/lib/app-config";
import type { Me } from "@/lib/api";
import { useByokKeys, type ByokKey } from "@/lib/byok";
import { useSession } from "@/lib/session";
import { radius, useTheme } from "@/lib/theme";
import { Text } from "./ui";

/**
 * Port of apps/web/src/components/prompt/model-picker.tsx: the "● Auto ▾" pill, then the Codaq
 * modes (Fast / Pro / Max) the server lists in /me with what this plan may use (locked ones show
 * the plan they need). An older API without modes gets its model list instead. Bottom sheet.
 */
const AUTO = { id: "auto", label: "Auto", description: "Codaq picks the best model for each task", available: true, minPlan: undefined as string | undefined };
const ICONS: Record<string, typeof Zap> = { "codaq-fast": Zap, "codaq-pro": Gauge, "codaq-max": Rocket };

/**
 * The choice to send: the saved one if this account may use it right now, otherwise Auto. Keeps
 * what's sent identical to what the picker shows (a model saved before modes existed, or a mode
 * the plan lost, would otherwise still be sent while the pill says Auto).
 */
export function validChoice(me: Me | null | undefined, value: string, byok?: ByokKey[] | null): string {
  if (value === "auto" || !me) return "auto";
  // Your own API key: only while it's turned on (the server checks the plan and the key too).
  if (value.startsWith("byok:")) return byok?.some((k) => `byok:${k.provider}` === value) ? value : "auto";
  const list: { id: string; available: boolean }[] = me.modes?.length ? me.modes : me.models;
  return list.some((o) => o.id === value && o.available) ? value : "auto";
}

export function ModelPicker({ value, onChange, disabled }: { value: string; onChange: (m: string) => void; disabled?: boolean }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { me } = useSession();
  const [open, setOpen] = useState(false);
  const cfg = useAppConfig();
  const byModes = Boolean(me?.modes?.length);
  const models: { id: string; label: string; description: string; model?: string; available: boolean; minPlan?: string }[] = (byModes ? me?.modes : me?.models) ?? [];
  // On Free (no modes) the only choice is Codaq's free setup, so it's called "Free", not "Auto" (as on the web).
  const auto = byModes && !models.some((m) => m.available) ? { ...AUTO, label: "Free", description: "Codaq's free setup. It picks the model for each task." } : AUTO;
  const paid = Boolean(me && me.plan !== "FREE");
  const byok = useByokKeys(paid);
  const keyOptions = (byok ?? []).map((k) => ({ id: `byok:${k.provider}`, label: `${k.label} key`, description: `${k.model} on your own API key. No Codaq credit used.`, available: true, minPlan: undefined as string | undefined }));
  const options = [auto, ...models, ...keyOptions];
  // A chosen key that was turned off or deleted (once the list has loaded): back to Auto.
  useEffect(() => {
    if (byok && value.startsWith("byok:") && !byok.some((k) => `byok:${k.provider}` === value)) onChange("auto");
  }, [byok, value, onChange]);
  const lockFor = (id: string) => {
    const m = models.find((x) => x.id === id);
    return m && !m.available ? (m.minPlan ?? firstPlanWith(cfg, (l) => l.agent)?.id ?? "PRO") : null;
  };
  // A saved choice the plan no longer includes (or that is no longer offered) falls back to Auto.
  const current = (!lockFor(value) && options.find((o) => o.id === value)) || auto;

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`AI mode: ${current.label}`}
        accessibilityState={{ expanded: open, disabled: Boolean(disabled) }}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          borderRadius: radius.full,
          borderWidth: 1,
          borderColor: pressed ? `${t.pink}99` : t.line,
          backgroundColor: t.obsidian,
          paddingHorizontal: 12,
          paddingVertical: 6,
          opacity: disabled ? 0.5 : 1,
        })}
      >
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: t.pink }} />
        <Text tone="white" weight="500" style={{ fontSize: 12 }}>{current.label}</Text>
        <ChevronDown size={14} color={t.slate} />
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)} statusBarTranslucent>
        <Pressable style={{ flex: 1, backgroundColor: t.scrim }} onPress={() => setOpen(false)} accessibilityLabel="Close" />
        <View accessibilityViewIsModal style={{ maxHeight: "75%", backgroundColor: t.charcoal, borderTopLeftRadius: radius["2xl"], borderTopRightRadius: radius["2xl"], borderWidth: 1, borderColor: t.line, padding: 6, paddingBottom: 6 + insets.bottom }}>
          <Text tone="slate" weight="600" style={{ fontSize: 12, letterSpacing: 1.2, textTransform: "uppercase", paddingHorizontal: 12, paddingTop: 12, paddingBottom: 6 }}>{byModes ? "AI mode" : "AI model"}</Text>
          <ScrollView accessibilityRole="list">
            {options.map((o, i) => {
              const Icon = o.id.startsWith("byok:") ? KeyRound : ICONS[o.id];
              const lock = o.id === "auto" ? null : lockFor(o.id);
              const selected = o.id === current.id;
              return (
                <View key={o.id}>
                {i === 1 + models.length && keyOptions.length ? <Text tone="slate" weight="500" style={{ borderTopWidth: 1, borderTopColor: t.lineSoft, marginTop: 4, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 4, fontSize: 12 }}>Your API keys</Text> : null}
                {i === 1 && byModes ? <Text tone="slate" weight="500" style={{ borderTopWidth: 1, borderTopColor: t.lineSoft, marginTop: 4, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 4, fontSize: 12 }}>Or choose how hard Codaq works</Text> : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected, disabled: Boolean(lock) }}
                  disabled={Boolean(lock)}
                  onPress={() => {
                    onChange(o.id);
                    setOpen(false);
                  }}
                  style={({ pressed }) => ({ flexDirection: "row", alignItems: "flex-start", gap: 10, borderRadius: radius.lg, paddingHorizontal: 10, paddingVertical: 10, opacity: lock ? 0.6 : 1, backgroundColor: selected ? t.pinkTint : pressed ? t.fill : "transparent" })}
                >
                  {o.id === "auto" ? <Sparkles size={16} color={t.pink} style={{ marginTop: 2 }} /> : Icon ? <Icon size={16} color={t.pink} style={{ marginTop: 2 }} /> : <View style={{ marginTop: 6, width: 8, height: 8, borderRadius: 4, backgroundColor: `${t.slate}99` }} />}
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text tone="white" weight="500" numberOfLines={1} style={{ fontSize: 14 }}>
                      {o.label}
                      {o.id === "auto" ? <Text tone="slate" style={{ fontSize: 11 }}>  default</Text> : null}
                    </Text>
                    {"model" in o && o.model ? <Text tone="pink300" numberOfLines={1} style={{ fontSize: 11 }}>{o.model}</Text> : null}
                    <Text tone="slate" numberOfLines={2} style={{ fontSize: 12, lineHeight: 16 }}>{o.description}</Text>
                  </View>
                  {lock ? (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: radius.full, backgroundColor: t.pinkTint, paddingHorizontal: 8, paddingVertical: 2 }}>
                      <Lock size={12} color={t.pink} />
                      <Text tone="pink" weight="600" style={{ fontSize: 10 }}>{cfg.plans[lock as keyof typeof cfg.plans]?.shortName ?? cfg.plans[lock as keyof typeof cfg.plans]?.name ?? lock}</Text>
                    </View>
                  ) : selected ? (
                    <Check size={16} color={t.pink} style={{ marginTop: 2 }} />
                  ) : null}
                </Pressable>
                </View>
              );
            })}
          </ScrollView>
          {models.some((m) => !m.available) ? (
            <Text tone="slate" style={{ borderTopWidth: 1, borderTopColor: t.lineSoft, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 6, fontSize: 12 }}>
              {byModes ? (models.some((m) => m.available) ? "More modes are included in higher plans." : "Codaq modes are included in paid plans.") : "Locked models are included in higher plans."}
            </Text>
          ) : null}
        </View>
      </Modal>
    </>
  );
}
