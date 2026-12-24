import { File } from "expo-file-system";
import { AudioModule, RecordingPresets, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from "expo-audio";
import { Mic, Square } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable } from "react-native";
import { Text } from "@/components/ui";
import { api } from "@/lib/api";
import { userMessage } from "@/lib/errors";
import { radius, useTheme } from "@/lib/theme";
import { showDialog } from "./dialog";

const MAX_SECONDS = 60;

/**
 * Speak instead of typing (free). Tap to record, tap again to stop (or it stops at 60 s); the
 * text is added to the message box. The recording goes to Codaq only and is deleted once
 * transcribed.
 */
export function VoiceButton({ onText, disabled }: { onText: (text: string) => void; disabled?: boolean }) {
  const t = useTheme();
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const state = useAudioRecorderState(recorder);
  const [working, setWorking] = useState(false);
  const stopping = useRef(false);

  const send = async (uri: string) => {
    setWorking(true);
    try {
      const audio = await new File(uri).base64();
      let r = await api<{ id: string; pending: boolean; text?: string }>("/voice", { method: "POST", body: { audio, contentType: "audio/mp4" }, timeoutMs: 35_000 });
      for (let i = 0; r.pending && i < 4; i++) r = { ...r, ...(await api<{ pending: boolean; text?: string }>(`/voice/${r.id}`, { method: "POST", body: {}, timeoutMs: 35_000 })) };
      if (r.text) onText(r.text);
      else showDialog("Voice", "We couldn't hear anything. Try again a little closer to the microphone.");
    } catch (e) {
      showDialog("Voice", userMessage(e));
    } finally {
      setWorking(false);
      new File(uri).delete?.();
    }
  };

  const stop = async () => {
    if (stopping.current) return;
    stopping.current = true;
    try {
      await recorder.stop();
      if (recorder.uri) await send(recorder.uri);
    } finally {
      stopping.current = false;
    }
  };

  // Stop by itself at the limit.
  useEffect(() => {
    if (state.isRecording && state.durationMillis >= MAX_SECONDS * 1000) void stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.isRecording, state.durationMillis]);

  const start = async () => {
    const perm = await AudioModule.requestRecordingPermissionsAsync();
    if (!perm.granted) {
      // Can still ask: the OS prompt was shown and declined, so just stop quietly. Permanently
      // denied (can't ask again): one tap to the right place to turn it on.
      if (perm.canAskAgain === false) {
        showDialog("Microphone", "To speak your messages, turn on microphone access for Codaq in your phone's settings.", [
          { text: "Open settings", onPress: () => void Linking.openSettings() },
          { text: "Not now", style: "cancel" },
        ]);
      }
      return;
    }
    await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
    await recorder.prepareToRecordAsync();
    recorder.record();
  };

  const secs = Math.floor(state.durationMillis / 1000);
  return (
    <Pressable
      testID="voice"
      accessibilityRole="button"
      accessibilityLabel={state.isRecording ? "Stop recording" : "Speak your message"}
      disabled={disabled || working}
      onPress={() => void (state.isRecording ? stop() : start())}
      hitSlop={6}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, padding: 6, borderRadius: radius.full, backgroundColor: state.isRecording ? `${t.danger}26` : "transparent", opacity: disabled ? 0.5 : 1 }}
    >
      {working ? <ActivityIndicator size="small" color={t.slate2} /> : state.isRecording ? <Square size={16} color={t.danger} /> : <Mic size={18} color={t.slate2} />}
      {state.isRecording ? <Text tone="danger" mono style={{ fontSize: 12 }}>{`0:${String(secs).padStart(2, "0")}`}</Text> : null}
    </Pressable>
  );
}
