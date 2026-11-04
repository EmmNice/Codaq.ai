"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Mic, Square } from "lucide-react";
import { cn } from "@codaq/ui";
import { api, ApiError } from "@/lib/api";

const MAX_SECONDS = 60;
const TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];

async function toBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * Speak instead of typing (free). Tap to record, tap again to stop (or it stops at 60 s); the
 * text is added to the message box. Audio goes to Codaq only and is deleted once transcribed.
 */
export function VoiceButton({ onText, disabled, className }: { onText: (text: string) => void; disabled?: boolean; className?: string }) {
  const [state, setState] = useState<"idle" | "recording" | "working">("idle");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const supported = typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);

  useEffect(() => () => {
    if (timer.current) clearInterval(timer.current);
    rec.current?.stream.getTracks().forEach((t) => t.stop());
  }, []);

  const send = async (blob: Blob, type: string) => {
    setState("working");
    try {
      const language = navigator.language && /^[a-z]{2}-[A-Z]{2}$/.test(navigator.language) ? navigator.language : "en-US";
      let r = await api<{ id: string; pending: boolean; text?: string }>("/voice", { method: "POST", body: { audio: await toBase64(blob), contentType: type, language } });
      for (let i = 0; r.pending && i < 4; i++) r = { ...r, ...(await api<{ pending: boolean; text?: string }>(`/voice/${r.id}`, { method: "POST", body: {} })) };
      if (r.pending) throw new Error("Transcription is taking longer than usual. Please try again.");
      if (r.text) onText(r.text);
      else setError("We couldn't hear anything. Try again a little closer to the microphone.");
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : "Voice didn't work. Please type your message.");
    } finally {
      setState("idle");
    }
  };

  const start = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
      const r = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 48_000 } : undefined);
      const chunks: Blob[] = [];
      r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timer.current) clearInterval(timer.current);
        const mime = (r.mimeType || type || "audio/webm").split(";")[0]!;
        void send(new Blob(chunks, { type: mime }), mime);
      };
      rec.current = r;
      r.start();
      setSeconds(0);
      setState("recording");
      timer.current = setInterval(() => {
        setSeconds((s) => {
          if (s + 1 >= MAX_SECONDS) r.state === "recording" && r.stop();
          return s + 1;
        });
      }, 1000);
    } catch {
      setError("Allow microphone access in your browser to use voice.");
    }
  };
  const stop = () => rec.current?.state === "recording" && rec.current.stop();

  if (!supported) return null;
  return (
    <span className="relative inline-flex">
      <button
        type="button"
        onClick={() => (state === "recording" ? stop() : state === "idle" ? void start() : undefined)}
        disabled={disabled || state === "working"}
        aria-label={state === "recording" ? "Stop recording" : "Speak your message"}
        title={state === "recording" ? "Stop recording" : "Speak your message (free)"}
        className={cn("inline-flex items-center gap-1 rounded-full p-2 text-slate transition hover:bg-white/5 hover:text-white disabled:opacity-50", state === "recording" && "bg-danger/15 text-danger hover:text-danger", className)}
      >
        {state === "working" ? <Loader2 className="size-4 animate-spin" /> : state === "recording" ? <Square className="size-4" /> : <Mic className="size-4" />}
        {state === "recording" && <span className="font-mono text-xs">{`0:${String(seconds).padStart(2, "0")}`}</span>}
      </button>
      {error && (
        <span role="alert" className="absolute bottom-full right-0 z-10 mb-2 w-64 max-w-[calc(100vw-1.5rem)] rounded-lg border border-line bg-charcoal px-3 py-2 text-xs text-slate-2 shadow-lg" onClick={() => setError(null)}>
          {error}
        </span>
      )}
    </span>
  );
}
