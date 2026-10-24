import { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, TextInput, View, type ScrollViewInstance } from "react-native";
import { formatUsd } from "@codaq/core";
import type { Generation } from "@/lib/api";
import { config } from "@/lib/config";
import { radius, useTheme } from "@/lib/theme";
import type { Notice, PendingPermission, PendingQuestion, PendingSecret, SentMessage, StreamState } from "@/lib/use-agent";
import { ModelPicker } from "./model-picker";
import { Button, Text } from "./ui";

/** Drops "Upgrade your plan…" style sentences from plan-limit messages. */
export function neutralUpgradeText(text: string): string {
  const kept = text
    .split(/(?<=[.!?])\s+/)
    .filter((s) => !/\b(upgrade|choose a plan|subscribe|buy|purchase)\b/i.test(s))
    .join(" ")
    .trim();
  return kept || "This isn't included in your current plan.";
}

/**
 * The agent asked for an API key. The value goes straight to the server, which stores it in the
 * project's encrypted environment; it's never shown in the chat, logged, or kept in app state.
 */
function SecretBox({ secret, onAnswer }: { secret: PendingSecret; onAnswer: (requestId: string, value: string | null) => void }) {
  const t = useTheme();
  const [value, setValue] = useState("");
  const send = (v: string | null) => {
    onAnswer(secret.requestId, v);
    setValue("");
  };
  return (
    <View testID="secret-box" style={[styles.card, { borderColor: t.pink, backgroundColor: t.pinkTint }]}>
      <Text style={{ fontWeight: "600" }}>Codaq needs a key: {secret.name}</Text>
      <Text tone="body" style={{ marginTop: 6 }}>{secret.description}</Text>
      {secret.link && /^https:\/\//i.test(secret.link) ? (
        <Text tone="pink" style={{ marginTop: 6, fontSize: 13 }} accessibilityRole="link" onPress={() => void Linking.openURL(secret.link!)}>
          Where to get it ›
        </Text>
      ) : null}
      <TextInput
        value={value}
        onChangeText={setValue}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        importantForAutofill="no"
        textContentType="none"
        placeholder={secret.name}
        placeholderTextColor={t.muted}
        accessibilityLabel={`Value for ${secret.name}`}
        style={[styles.secretInput, { color: t.text, borderColor: t.line, backgroundColor: t.card }]}
      />
      {secret.error ? <Text tone="danger" style={{ fontSize: 13, marginTop: 6 }}>{secret.error}</Text> : null}
      <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
        <Button title="Save key" busy={secret.sending} disabled={!value.trim()} onPress={() => send(value.trim())} style={{ flex: 1, minHeight: 40 }} />
        <Button title="Skip" variant="outline" disabled={secret.sending} onPress={() => send(null)} style={{ flex: 1, minHeight: 40 }} />
      </View>
      <Text tone="muted" style={{ fontSize: 12, marginTop: 8 }}>Stored encrypted in this project&apos;s environment variables. Codaq never shows it in the chat.</Text>
    </View>
  );
}

function UserBubble({ text }: { text: string }) {
  const t = useTheme();
  return (
    <View style={[styles.user, { backgroundColor: t.pinkTint, borderColor: `${t.pink}33` }]}>
      <Text>{text}</Text>
    </View>
  );
}

function FileList({ files, writing }: { files: string[]; writing?: string | null }) {
  if (!files.length && !writing) return null;
  return (
    <View style={{ gap: 2, marginTop: 8 }}>
      {files.slice(0, 12).map((f) => (
        <Text key={f} tone="muted" style={styles.mono} numberOfLines={1}>
          ✓ {f}
        </Text>
      ))}
      {files.length > 12 ? <Text tone="muted" style={styles.mono}>+{files.length - 12} more</Text> : null}
      {writing ? (
        <Text tone="pink" style={styles.mono} numberOfLines={1}>
          ✎ {writing}
        </Text>
      ) : null}
    </View>
  );
}

function Reply({ children }: { children: React.ReactNode }) {
  const t = useTheme();
  return <View style={[styles.reply, { backgroundColor: t.card, borderColor: t.line }]}>{children}</View>;
}

function PastTurn({ g }: { g: Generation }) {
  const failed = g.checks?.build.status === "failed";
  return (
    <View style={styles.turn} testID={`turn-${g.generationId}`}>
      <UserBubble text={g.prompt} />
      <Reply>
        <Text tone="body">{g.message || (g.stopped ? "Stopped." : "Done.")}</Text>
        {g.mode !== "chat" ? <FileList files={g.files ?? []} /> : null}
        <Text tone="muted" style={{ fontSize: 12, marginTop: 8 }}>
          {failed ? "Build failed · " : ""}
          {formatUsd(g.chargedMicro, { precision: 3 })}
        </Text>
      </Reply>
    </View>
  );
}

function LiveTurn({ s, steers }: { s: StreamState; steers: SentMessage[] }) {
  const t = useTheme();
  const status =
    s.stage === "connecting"
      ? "Connecting…"
      : s.stage === "reconnecting"
        ? "Connection dropped. Codaq is still working; waiting for the result…"
        : s.stage === "routing"
          ? "Reading your request…"
          : s.mode === "chat"
            ? s.message
              ? null
              : "Thinking…"
            : s.summarizing
              ? "Wrapping up…"
              : "Working on it…";
  const done = s.summarizing ? s.plan.length : Math.min(s.filesWritten.length, Math.max(0, s.plan.length - 1));
  return (
    <View style={styles.turn}>
      <UserBubble text={s.prompt} />
      <Reply>
        {status ? <Text testID="task-status" tone="pink" style={{ fontSize: 14, fontWeight: "600" }}>{status}</Text> : null}
        <View testID={`task-stage-${s.stage}`} accessible accessibilityLabel={`task-stage-${s.stage}`} style={{ width: 1, height: 1, backgroundColor: t.card }} />
        {s.modelLabel ? <Text tone="muted" style={{ fontSize: 12 }}>{s.modelLabel}</Text> : null}
        {s.plan.map((step, i) => (
          <Text key={i} tone={i < done ? "muted" : "body"} style={{ fontSize: 14, marginTop: 4 }}>
            {i < done ? "✓" : "○"} {step}
          </Text>
        ))}
        {s.message ? <Text tone="body" style={{ marginTop: 6 }}>{s.message}</Text> : null}
        {s.mode !== "chat" ? <FileList files={s.filesWritten} writing={s.writing} /> : null}
      </Reply>
      {steers.map((m) => (
        <View key={m.id} style={{ alignItems: "flex-end", gap: 2 }}>
          <UserBubble text={m.text} />
          <Text tone="muted" style={{ fontSize: 11 }}>
            {m.status === "applied" ? "Applied" : m.status === "sent" ? "Codaq will apply this at its next step" : "Sending…"}
          </Text>
        </View>
      ))}
    </View>
  );
}

export function Chat({
  generations,
  stream,
  steers,
  notice,
  permission,
  question,
  secret,
  onSecret,
  canBuild,
  disabled,
  model,
  onModelChange,
  onSend,
  onSteer,
  onStop,
  onDecide,
}: {
  generations: Generation[];
  stream: StreamState | null;
  steers: SentMessage[];
  notice: Notice | null;
  permission: PendingPermission | null;
  question: PendingQuestion | null;
  secret: PendingSecret | null;
  onSecret: (requestId: string, value: string | null) => void;
  /** False on the Free plan: chat only, no agent. */
  canBuild: boolean;
  disabled: boolean;
  model: string;
  onModelChange: (m: string) => void;
  onSend: (prompt: string) => void;
  onSteer: (text: string) => void;
  onStop: () => void;
  onDecide: (requestId: string, decision: "approved" | "denied") => void;
}) {
  const t = useTheme();
  const [prompt, setPrompt] = useState("");
  const scroll = useRef<ScrollViewInstance>(null);
  const busy = Boolean(stream);

  useEffect(() => {
    const id = setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 50);
    return () => clearTimeout(id);
  }, [generations.length, stream?.message, stream?.filesWritten.length, steers.length, permission, question, notice]);

  const submit = (text = prompt) => {
    const value = text.trim();
    if (!value || disabled) return;
    if (busy) onSteer(value);
    else onSend(value);
    setPrompt("");
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined} keyboardVerticalOffset={100}>
      <ScrollView ref={scroll} contentContainerStyle={{ padding: 16, gap: 18 }} keyboardShouldPersistTaps="handled">
        {!generations.length && !stream ? (
          <View style={{ paddingVertical: 32, gap: 6 }}>
            <Text style={{ fontSize: 18, fontWeight: "600" }}>What should we build?</Text>
            <Text tone="muted">
              {canBuild
                ? "Describe your app and Codaq will plan it, write the code and show a live preview."
                : "On the Free plan you can chat with Codaq to plan your app. The agent that writes the code is on Pay as you go and paid plans."}
            </Text>
          </View>
        ) : null}
        {generations.map((g) => (
          <PastTurn key={g.generationId} g={g} />
        ))}
        {stream ? <LiveTurn s={stream} steers={steers} /> : null}

        {permission ? (
          <View style={[styles.card, { borderColor: t.warning, backgroundColor: `${t.warning}1a` }]} accessibilityRole="alert">
            <Text style={{ fontWeight: "600" }}>Codaq needs your permission</Text>
            <Text style={{ fontWeight: "600", marginTop: 6 }}>{permission.title}</Text>
            <Text tone="body" style={{ marginTop: 4 }}>{permission.detail}</Text>
            <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
              <Button title="Allow" onPress={() => onDecide(permission.requestId, "approved")} style={{ flex: 1, minHeight: 40 }} />
              <Button title="Don't allow" variant="outline" onPress={() => onDecide(permission.requestId, "denied")} style={{ flex: 1, minHeight: 40 }} />
            </View>
          </View>
        ) : null}

        {question ? (
          <View style={[styles.card, { borderColor: t.line, backgroundColor: t.card2 }]}>
            <Text style={{ fontWeight: "600" }}>Codaq has a question</Text>
            <Text tone="body" style={{ marginTop: 6 }}>{question.question}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
              {question.options.map((o) => (
                <Button key={o} title={o} variant="outline" onPress={() => onSteer(o)} style={{ minHeight: 36 }} />
              ))}
            </View>
            <Text tone="muted" style={{ fontSize: 12, marginTop: 8 }}>Pick an option or type your answer below.</Text>
          </View>
        ) : null}

        {secret ? <SecretBox key={secret.requestId} secret={secret} onAnswer={onSecret} /> : null}

        {notice ? (
          <View
            accessibilityRole="alert"
            style={[
              styles.card,
              notice.kind === "error" && { borderColor: t.danger, backgroundColor: `${t.danger}1a` },
              notice.kind === "info" && { borderColor: t.line, backgroundColor: t.card2 },
              notice.kind === "upgrade" && { borderColor: t.pink, backgroundColor: t.pinkTint },
            ]}
          >
            {/* Server texts for plan limits say "Upgrade…"; without purchase links that would be a
                call to action the stores don't allow, so show a neutral line instead. */}
            <Text tone={notice.kind === "error" ? "danger" : "body"}>
              {notice.kind === "upgrade" && !config.purchaseLinks ? neutralUpgradeText(notice.text) : notice.text}
            </Text>
            {notice.kind === "upgrade" && config.purchaseLinks ? (
              <Button title="See plans" style={{ marginTop: 12, minHeight: 40 }} onPress={() => void Linking.openURL(`${config.siteUrl}/billing`)} />
            ) : null}
          </View>
        ) : null}
      </ScrollView>

      <View style={[styles.composer, { borderColor: t.line, backgroundColor: t.card }]}>
        <TextInput
          value={prompt}
          onChangeText={setPrompt}
          editable={!disabled}
          multiline
          maxLength={8000}
          placeholder={busy ? (question ? "Type your answer…" : "Message Codaq while it works…") : !canBuild ? "Ask Codaq a question…" : generations.length ? "Ask for a change…" : "Describe your app…"}
          placeholderTextColor={t.muted}
          selectionColor={t.pink}
          style={[styles.input, { color: t.text }]}
          accessibilityLabel="Message Codaq"
        />
        <View style={styles.row}>
          <ModelPicker value={model} onChange={onModelChange} disabled={busy} />
          <View style={{ flex: 1 }} />
          {busy ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Stop" onPress={onStop} style={[styles.round, { borderColor: t.line }]}>
              <View style={{ width: 12, height: 12, borderRadius: 2, backgroundColor: t.text }} />
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send"
            disabled={!prompt.trim() || disabled}
            onPress={() => submit()}
            style={[styles.round, { backgroundColor: t.pink, borderColor: t.pink, opacity: !prompt.trim() || disabled ? 0.4 : 1 }]}
          >
            <Text style={{ color: t.onPink, fontSize: 18, fontWeight: "700" }}>↑</Text>
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  turn: { gap: 10 },
  user: { alignSelf: "flex-end", maxWidth: "88%", borderRadius: 18, borderBottomRightRadius: 6, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10 },
  reply: { borderRadius: radius.card, borderWidth: 1, padding: 14 },
  card: { borderRadius: radius.button, borderWidth: 1, padding: 14 },
  secretInput: { minHeight: 44, borderWidth: 1, borderRadius: radius.input, paddingHorizontal: 12, fontSize: 15, marginTop: 10 },
  mono: { fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }), fontSize: 12 },
  composer: { margin: 12, borderRadius: radius.card, borderWidth: 1, padding: 10, gap: 8 },
  input: { maxHeight: 140, minHeight: 44, fontSize: 16, paddingHorizontal: 4, textAlignVertical: "top" },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  round: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, alignItems: "center", justifyContent: "center" },
});
