import * as WebBrowser from "expo-web-browser";
import { Check, ChevronDown, Cpu, Gauge, KeyRound, Lock, Rocket, Sparkles, X, Zap } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { firstPlanWith, useAppConfig } from "@/lib/app-config";
import type { Me } from "@/lib/api";
import { useByokKeys, type ByokKey } from "@/lib/byok";
import { useSession } from "@/lib/session";
import { radius, useTheme } from "@/lib/theme";
import { config } from "@/lib/config";
import { Button, Text } from "./ui";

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
  const list: { id: string; available: boolean }[] = me.modes?.length ? [...me.modes, ...(me.plan !== "FREE" ? me.models : [])] : me.models;
  return list.some((o) => o.id === value && o.available) ? value : "auto";
}

export function ModelPicker({ value, onChange, disabled }: { value: string; onChange: (m: string) => void; disabled?: boolean }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { me } = useSession();
  const [open, setOpen] = useState(false);
  const cfg = useAppConfig();
  const byModes = Boolean(me?.modes?.length);
  const models: { id: string; label: string; description: string; available: boolean; minPlan?: string }[] = (byModes ? me?.modes : me?.models) ?? [];
  // On Free (no modes) the only choice is Codaq's free setup, so it's called "Free", not "Auto" (as on the web).
  const auto = byModes && !models.some((m) => m.available) ? { ...AUTO, label: "Free", description: "Codaq's free setup. It picks the model for each task." } : AUTO;
  const paid = Boolean(me && me.plan !== "FREE");
  const byok = useByokKeys(paid);
  const keyOptions = (byok ?? []).map((k) => ({ id: `byok:${k.provider}`, label: `${k.label} key`, description: `${k.model} on your own API key. No Codaq credit used.`, available: true, minPlan: undefined as string | undefined }));
  // Paid plans can also pick a specific model their plan includes (Plus: Haiku, Sonnet…), as on the web.
  const planModels = byModes && paid ? (me?.models ?? []).filter((m) => m.available).map((m) => ({ id: m.id, label: m.label, description: m.description, available: true, minPlan: undefined as string | undefined })) : [];
  const options = [auto, ...models, ...planModels, ...keyOptions];
  const [unlock, setUnlock] = useState<(typeof models)[number] & { models?: string[] } | null>(null);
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
              const Icon = o.id.startsWith("byok:") ? KeyRound : planModels.some((m) => m.id === o.id) ? Cpu : ICONS[o.id];
              const lock = o.id === "auto" ? null : lockFor(o.id);
              const selected = o.id === current.id;
              return (
                <View key={o.id}>
                {i === 1 + models.length && planModels.length ? <Text tone="slate" weight="500" style={{ borderTopWidth: 1, borderTopColor: t.lineSoft, marginTop: 4, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 4, fontSize: 12 }}>Or pick a model on your plan</Text> : null}
                {i === 1 + models.length + planModels.length && keyOptions.length ? <Text tone="slate" weight="500" style={{ borderTopWidth: 1, borderTopColor: t.lineSoft, marginTop: 4, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 4, fontSize: 12 }}>Your API keys</Text> : null}
                {i === 1 && byModes ? <Text tone="slate" weight="500" style={{ borderTopWidth: 1, borderTopColor: t.lineSoft, marginTop: 4, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 4, fontSize: 12 }}>Or choose how hard Codaq works</Text> : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityHint={lock ? "Shows what upgrading unlocks" : undefined}
                  onPress={() => {
                    setOpen(false);
                    // A locked mode explains what the upgrade unlocks instead of doing nothing (as on the web).
                    if (lock) return setUnlock(models.find((m) => m.id === o.id) ?? null);
                    onChange(o.id);
                  }}
                  style={({ pressed }) => ({ flexDirection: "row", alignItems: "flex-start", gap: 10, borderRadius: radius.lg, paddingHorizontal: 10, paddingVertical: 10, opacity: lock ? 0.6 : 1, backgroundColor: selected ? t.pinkTint : pressed ? t.fill : "transparent" })}
                >
                  {o.id === "auto" ? <Sparkles size={16} color={t.pink} style={{ marginTop: 2 }} /> : Icon ? <Icon size={16} color={t.pink} style={{ marginTop: 2 }} /> : <View style={{ marginTop: 6, width: 8, height: 8, borderRadius: 4, backgroundColor: `${t.slate}99` }} />}
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text tone="white" weight="500" numberOfLines={1} style={{ fontSize: 14 }}>
                      {o.label}
                      {o.id === "auto" ? <Text tone="slate" style={{ fontSize: 11 }}>  default</Text> : null}
                    </Text>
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
      {unlock ? <UnlockSheet mode={unlock.label} plan={unlock.minPlan ?? "PRO"} models={unlock.models ?? []} onClose={() => setUnlock(null)} /> : null}
    </>
  );
}

/** "Unlock Codaq's full potential" (port of the web's UnlockDialog): the models a plan unlocks. */
function UnlockSheet({ mode, plan, models, onClose }: { mode: string; plan: string; models: string[]; onClose: () => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const cfg = useAppConfig();
  const p = cfg.plans[plan as keyof typeof cfg.plans];
  const name = p?.name ?? plan;
  const credit = p ? `$${Math.round(p.creditsMicro / 1_000_000)}` : null;
  const [tab, setTab] = useState<"models" | "usage">("models");
  const mark = (m: string) => (/^claude/i.test(m) ? { l: "A", c: "#d97757" } : /^gpt/i.test(m) ? { l: "◎", c: t.white } : /^llama/i.test(m) ? { l: "L", c: "#7dd3fc" } : { l: m.slice(0, 1), c: t.pink });
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={{ flex: 1, backgroundColor: t.scrim }} onPress={onClose} accessibilityLabel="Close" />
      <View testID="unlock-sheet" accessibilityViewIsModal style={{ backgroundColor: t.charcoal, borderTopLeftRadius: radius["3xl"], borderTopRightRadius: radius["3xl"], borderWidth: 1, borderColor: t.line, padding: 24, paddingBottom: 24 + insets.bottom, gap: 16 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
          <Text tone="white" weight="600" style={{ flex: 1, fontSize: 24, lineHeight: 30 }}>Unlock Codaq&apos;s full potential</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={10}>
            <X size={22} color={t.slate2} />
          </Pressable>
        </View>
        <View style={{ flexDirection: "row", gap: 6 }}>
          {([["models", "High power models"], ["usage", "More usage"]] as const).map(([id, label]) => (
            <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: tab === id }} onPress={() => setTab(id)} style={{ borderRadius: radius.xl, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: tab === id ? t.fill : "transparent" }}>
              <Text tone={tab === id ? "white" : "slate2"} style={{ fontSize: 14 }}>{label}</Text>
            </Pressable>
          ))}
        </View>
        <View style={{ minHeight: 170, borderRadius: radius["2xl"], borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.obsidian, padding: 8, gap: 4 }}>
          {tab === "models" ? (
            models.length ? (
              models.map((m, i) => (
                <View key={m} style={{ flexDirection: "row", alignItems: "center", gap: 12, borderRadius: radius.xl, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: i === 0 ? t.pinkTint : "transparent" }}>
                  <View style={{ width: 24, height: 24, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: `${mark(m).c}26` }}>
                    <Text weight="700" style={{ color: mark(m).c, fontSize: 12 }}>{mark(m).l}</Text>
                  </View>
                  <Text tone="white" style={{ fontSize: 15 }}>{m}</Text>
                </View>
              ))
            ) : (
              <Text tone="slate" style={{ padding: 12, fontSize: 14 }}>Codaq&apos;s strongest models for this mode.</Text>
            )
          ) : (
            <View style={{ padding: 10, gap: 8 }}>
              {credit ? <Text style={{ fontSize: 14 }}><Text tone="white" weight="600">{credit}</Text> of AI credit every month</Text> : null}
              <Text style={{ fontSize: 14 }}>{mode} for the tasks that need it, Auto for everything else</Text>
              <Text style={{ fontSize: 14 }}>Plan mode and Autonomous mode</Text>
            </View>
          )}
        </View>
        <Text tone="slate" style={{ fontSize: 14, lineHeight: 20 }}>{mode} is included in {name}. Choose a mode per task.</Text>
        {config.purchaseLinks ? <Button testID="unlock-upgrade" title={`Upgrade to ${name}`} onPress={() => (onClose(), void WebBrowser.openBrowserAsync(`${config.siteUrl}/billing`))} /> : null}
        <Pressable accessibilityRole="button" onPress={onClose} style={{ alignItems: "center", paddingVertical: 4 }}>
          <Text tone="slate2" style={{ fontSize: 14 }}>Not now</Text>
        </Pressable>
      </View>
    </Modal>
  );
}
