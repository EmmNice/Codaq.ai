"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { cn, Switch } from "@codaq/ui";
import { useAutoPreview, useSendBehavior } from "@/lib/agent-prefs";
import { account } from "@/lib/api";
import { useTheme, type ThemeChoice } from "@/lib/theme";
import { Panel } from "./ui";

export function AppearanceSection() {
  const [theme, setTheme] = useTheme();
  const choices: {
    id: ThemeChoice;
    label: string;
    icon: typeof Sun;
    hint: string;
  }[] = [
    { id: "light", label: "Light", icon: Sun, hint: "Bright background" },
    { id: "dark", label: "Dark", icon: Moon, hint: "Easy on the eyes" },
    { id: "system", label: "System", icon: Monitor, hint: "Match your device" },
  ];
  return (
    <Panel title="Theme" description="Applies on this device.">
      <div
        role="radiogroup"
        aria-label="Theme"
        className="grid gap-3 sm:grid-cols-3"
      >
        {choices.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={theme === c.id}
            onClick={() => setTheme(c.id)}
            className={cn(
              "rounded-xl border p-4 text-left transition",
              theme === c.id
                ? "border-pink bg-pink/[0.06]"
                : "border-line hover:border-slate/50",
            )}
          >
            <c.icon
              className={cn(
                "size-5",
                theme === c.id ? "text-pink" : "text-slate",
              )}
            />
            <p className="mt-2 text-sm font-medium text-white">{c.label}</p>
            <p className="text-xs text-slate">{c.hint}</p>
          </button>
        ))}
      </div>
    </Panel>
  );
}

/** Everyone: what a message sent mid-task does, and whether Preview opens by itself. */
export function WorkingPrefs() {
  const [send, setSend] = useSendBehavior();
  const [autoPreview, setAutoPreview] = useAutoPreview();
  const opts = [
    { id: "steer" as const, title: "Steer", body: "Codaq takes it into account in the task it's working on." },
    { id: "queue" as const, title: "Queue", body: "It waits and runs as the next task when this one finishes." },
  ];
  return (
    <>
      <Panel title="Messages while Codaq works" description="What happens when you send a message before the current task is done.">
        <div role="radiogroup" aria-label="Messages while Codaq works" className="grid gap-2 sm:grid-cols-2">
          {opts.map((o) => (
            <button key={o.id} type="button" role="radio" aria-checked={send === o.id} onClick={() => setSend(o.id)} className={cn("rounded-xl border p-4 text-left transition", send === o.id ? "border-pink/60 bg-pink/10" : "border-line-soft bg-obsidian/60 hover:border-slate/50")}>
              <span className="block text-sm font-medium text-white">{o.title}</span>
              <span className="mt-1 block text-xs text-slate">{o.body}</span>
            </button>
          ))}
        </div>
      </Panel>
      <Panel title="Preview" description="Show the app as soon as Codaq starts building.">
        <div className="flex items-center justify-between gap-4 rounded-xl border border-line-soft bg-obsidian/60 px-4 py-3">
          <p className="text-sm font-medium text-white">Open Preview automatically</p>
          <Switch label="Open Preview automatically" checked={autoPreview} onChange={setAutoPreview} />
        </div>
      </Panel>
    </>
  );
}
