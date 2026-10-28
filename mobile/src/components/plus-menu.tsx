import { Check, ChevronDown, ClipboardList, GitPullRequest, Hammer, ListChecks, Paperclip, Plus } from "lucide-react-native";
import { useState } from "react";
import { Modal, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { radius, useTheme } from "@/lib/theme";
import { Text } from "./ui";

/**
 * The chat box's "+" (like Replit, and the web's PlusMenu): attach, Plan mode (paid) and work on a
 * repository in one sheet, so the box keeps only the model, the mic and send.
 */
export function PlusMenu({ onAttach, attachDisabled, planMode, onPlanModeChange, specMode, onSpecModeChange, onRepo, disabled }: { onAttach?: () => void; attachDisabled?: boolean; planMode?: boolean; onPlanModeChange?: (v: boolean) => void; specMode?: boolean; onSpecModeChange?: (v: boolean) => void; onRepo?: () => void; disabled?: boolean }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  if (!onAttach && !onPlanModeChange && !onSpecModeChange && !onRepo) return null;
  const run = (fn: () => void) => () => {
    setOpen(false);
    // Let the sheet close before the picker opens (Android drops a second modal opened at once).
    setTimeout(fn, 250);
  };
  return (
    <>
      <Pressable testID="plus-menu" accessibilityRole="button" accessibilityLabel="More options" accessibilityHint="Attach files, work on a repository" disabled={disabled} onPress={() => setOpen(true)} hitSlop={6} style={({ pressed }) => ({ width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center", backgroundColor: pressed || open ? t.fill : "transparent", opacity: disabled ? 0.4 : 1 })}>
        <Plus size={20} color={t.slate2} />
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)} statusBarTranslucent>
        <Pressable style={{ flex: 1, backgroundColor: t.scrim }} onPress={() => setOpen(false)} accessibilityLabel="Close" />
        <View accessibilityViewIsModal style={{ backgroundColor: t.charcoal, borderTopLeftRadius: radius["2xl"], borderTopRightRadius: radius["2xl"], borderWidth: 1, borderColor: t.line, padding: 8, paddingBottom: 8 + insets.bottom }}>
          {onAttach ? <Row testID="plus-attach" icon={<Paperclip size={18} color={t.slate2} />} title="Attach images or a video" off={attachDisabled} onPress={run(onAttach)} /> : null}
          {onPlanModeChange ? <Row testID="plus-plan" icon={<ClipboardList size={18} color={t.slate2} />} title="Plan mode" hint="Review a plan before anything is built" checked={Boolean(planMode)} onPress={() => (setOpen(false), onPlanModeChange(!planMode))} /> : null}
          {onSpecModeChange ? <Row testID="plus-spec" icon={<ListChecks size={18} color={t.slate2} />} title="Spec mode" hint="Requirements, design and tasks, then build task by task" checked={Boolean(specMode)} onPress={() => (setOpen(false), onSpecModeChange(!specMode))} /> : null}
          {onRepo ? <Row testID="plus-repo" icon={<GitPullRequest size={18} color={t.slate2} />} title="Work on a repository" onPress={run(onRepo)} /> : null}
        </View>
      </Modal>
    </>
  );
}

function Row({ icon, title, hint, onPress, checked, off, testID }: { icon: React.ReactNode; title: string; hint?: string; onPress: () => void; checked?: boolean; off?: boolean; testID: string }) {
  const t = useTheme();
  return (
    <Pressable testID={testID} accessibilityRole={checked === undefined ? "button" : "switch"} accessibilityState={checked === undefined ? { disabled: off } : { checked, disabled: off }} disabled={off} onPress={onPress} style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, borderRadius: radius.lg, paddingHorizontal: 12, paddingVertical: 12, opacity: off ? 0.4 : 1, backgroundColor: pressed ? t.fill : "transparent" })}>
      {icon}
      <View style={{ flex: 1 }}>
        <Text tone="white" style={{ fontSize: 15 }}>{title}</Text>
        {hint ? <Text tone="slate" style={{ fontSize: 12 }}>{hint}</Text> : null}
      </View>
      {checked ? <Check size={18} color={t.pink} /> : null}
    </Pressable>
  );
}

export type ComposerMode = "build" | "plan" | "spec";
const MODE_INFO: Record<ComposerMode, { label: string; hint: string; Icon: typeof Hammer }> = {
  build: { label: "Build", hint: "Codaq makes the change right away", Icon: Hammer },
  plan: { label: "Plan", hint: "Review a plan before anything is built", Icon: ClipboardList },
  spec: { label: "Spec", hint: "Requirements, design and tasks, then build task by task", Icon: ListChecks },
};

/**
 * Always in the message box (paid plans, like the web's ModeSwitch): Build, Plan or Spec for the
 * next message. Stays visible while a task runs (disabled), so switching is never hidden.
 */
export function ModeSwitch({ mode, onChange, disabled }: { mode: ComposerMode; onChange: (m: ComposerMode) => void; disabled?: boolean }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const cur = MODE_INFO[mode];
  const on = mode !== "build";
  return (
    <>
      <Pressable
        testID="mode-switch"
        accessibilityRole="button"
        accessibilityLabel={`Mode: ${cur.label}. Change mode`}
        disabled={disabled}
        onPress={() => setOpen(true)}
        hitSlop={4}
        style={({ pressed }) => ({ flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 4, borderRadius: radius.full, paddingHorizontal: 10, paddingVertical: 6, borderWidth: 1, borderColor: on ? `${t.pink}66` : t.line, backgroundColor: on ? `${t.pink}33` : pressed ? t.fill : "transparent", opacity: disabled ? 0.5 : 1 })}
      >
        <cur.Icon size={14} color={on ? t.white : t.slate2} />
        <Text tone={on ? "white" : "slate2"} numberOfLines={1} style={{ fontSize: 12 }}>{cur.label}</Text>
        <ChevronDown size={12} color={t.slate} />
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)} statusBarTranslucent>
        <Pressable style={{ flex: 1, backgroundColor: t.scrim }} onPress={() => setOpen(false)} accessibilityLabel="Close" />
        <View accessibilityViewIsModal style={{ backgroundColor: t.charcoal, borderTopLeftRadius: radius["2xl"], borderTopRightRadius: radius["2xl"], borderWidth: 1, borderColor: t.line, padding: 8, paddingBottom: 8 + insets.bottom }}>
          {(Object.keys(MODE_INFO) as ComposerMode[]).map((m) => {
            const o = MODE_INFO[m];
            return <Row key={m} testID={`mode-${m}`} icon={<o.Icon size={18} color={t.slate2} />} title={o.label} hint={o.hint} checked={m === mode} onPress={() => (setOpen(false), onChange(m))} />;
          })}
        </View>
      </Modal>
    </>
  );
}
