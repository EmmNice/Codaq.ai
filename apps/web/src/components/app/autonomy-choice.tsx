"use client";

import { ShieldCheck, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { cn } from "@codaq/ui";
import type { Autonomy } from "@/lib/agent-prefs";

/**
 * Asked once, on a paid user's first message: should Codaq ask before sensitive steps, or work on
 * its own? The answer is saved (Settings → AI & agent changes it later). Resolves with the choice,
 * or null if the dialog is dismissed (the message is then sent with Ask first, the safe default).
 */
export function chooseAutonomy(): Promise<Autonomy | null> {
  if (typeof document === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = (v: Autonomy | null) => {
      root.unmount();
      host.remove();
      resolve(v);
    };
    root.render(<AutonomyChoice onDone={done} />);
  });
}

const OPTIONS: { id: Autonomy; title: string; body: string; icon: typeof Zap }[] = [
  { id: "ask", title: "Ask first", body: "Codaq stops and asks before sensitive steps: deleting files, adding packages, running risky commands.", icon: ShieldCheck },
  { id: "auto", title: "Autonomous", body: "Codaq works through the whole task without stopping. You can still message it while it works.", icon: Zap },
];

function AutonomyChoice({ onDone }: { onDone: (v: Autonomy | null) => void }) {
  const [pick, setPick] = useState<Autonomy>("ask");
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onDone(null);
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onDone]);
  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label="How should Codaq work?">
      <div className="absolute inset-0 bg-black/60" onClick={() => onDone(null)} />
      <div className="relative w-full max-w-md rounded-t-3xl border border-line bg-charcoal p-6 shadow-2xl sm:rounded-3xl">
        <h2 className="text-xl font-semibold text-white">How should Codaq work?</h2>
        <p className="mt-1 text-sm text-slate">Pick one now. You can change it any time in Settings → AI &amp; agent.</p>
        <div role="radiogroup" className="mt-5 space-y-2">
          {OPTIONS.map(({ id, title, body, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={pick === id}
              onClick={() => setPick(id)}
              className={cn("flex w-full items-start gap-3 rounded-2xl border p-4 text-left transition", pick === id ? "border-pink/60 bg-pink/10" : "border-line bg-obsidian hover:border-slate/50")}
            >
              <Icon className={cn("mt-0.5 size-5 shrink-0", pick === id ? "text-pink" : "text-slate-2")} />
              <span>
                <span className="block font-medium text-white">{title}</span>
                <span className="mt-0.5 block text-sm text-slate">{body}</span>
              </span>
            </button>
          ))}
        </div>
        <button type="button" autoFocus onClick={() => onDone(pick)} className="btn-primary mt-5 w-full py-2.5">
          Continue
        </button>
      </div>
    </div>
  );
}
