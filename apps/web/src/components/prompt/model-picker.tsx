"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, Gauge, KeyRound, Lock, Rocket, Sparkles, Zap } from "lucide-react";
import Link from "next/link";
import { MODE_ORDER, MODES, PLANS, type ByokProvider, type ModeChoiceId, type ModelId, type PlanId } from "@codaq/core";
import { Cpu } from "lucide-react";
import { UnlockDialog } from "./unlock-dialog";
import { cn } from "@codaq/ui";
import { ModelLogo } from "./model-logo";

/**
 * What the customer picks: Auto (the default: Codaq picks the best model for each task) or one of
 * the Codaq modes, a manual choice of how hard Codaq works. The server enforces which a plan has.
 */
export type ModeChoice = "auto" | ModeChoiceId | `byok:${ByokProvider}` | ModelId;
export type ModelChoice = ModeChoice;

export interface ModeAccess {
  id: string;
  label: string;
  description: string;
  /** Models the mode builds with on the plan that unlocks it (shown in the upgrade dialog). */
  models?: string[];
  available: boolean;
  minPlan: string;
}

const ICONS: Record<string, typeof Zap> = { auto: Sparkles, "codaq-fast": Zap, "codaq-pro": Gauge, "codaq-max": Rocket };
const AUTO: ModeAccess = { id: "auto", label: "Auto", description: "Codaq picks the best model for each task", available: true, minPlan: "FREE" };
/** Signed out: show the modes without locks (people choose after signing in). */
const PUBLIC: ModeAccess[] = MODE_ORDER.map((m) => ({ id: MODES[m].id, label: MODES[m].label, description: MODES[m].description, available: true, minPlan: "PRO" }));

export function ModelPicker({
  value,
  onChange,
  align = "left",
  direction = "down",
  modes,
  byok,
  currentPlan,
  models,
}: {
  value: ModelChoice;
  onChange: (v: ModelChoice) => void;
  align?: "left" | "right";
  direction?: "up" | "down";
  /** From /me: every mode with whether this plan may use it. The server enforces the same rule. */
  modes?: ModeAccess[];
  /** The customer's own API keys that are turned on (paid plans). Choosing one runs on that key. */
  byok?: { provider: ByokProvider; label: string; model: string }[];
  /** For "Stay on <plan>" in the upgrade dialog. */
  currentPlan?: PlanId;
  /** From /me: the plan's models. Paid plans can pin one (the ones the plan includes). */
  models?: { id: string; label: string; description: string; available: boolean }[];
}) {
  const [open, setOpen] = useState(false);
  const [unlock, setUnlock] = useState<ModeAccess | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const [shift, setShift] = useState(0);
  const noModes = !(modes ?? PUBLIC).some((o) => o.available);
  // On Free (no modes) the only choice is Codaq's free setup, so it's called "Free", not "Auto".
  const auto: ModeAccess = noModes ? { ...AUTO, label: "Free", description: "Codaq's free setup. It picks the model for each task." } : AUTO;
  const keyOptions: ModeAccess[] = (byok ?? []).map((k) => ({ id: `byok:${k.provider}`, label: `${k.label} key`, description: `${k.model} on your own API key. No Codaq credit used.`, available: true, minPlan: "PRO" }));
  // Paid plans can also pick a specific model their plan includes (Plus: Haiku, Sonnet…).
  const modelOptions: ModeAccess[] = noModes ? [] : (models ?? []).filter((m) => m.available).map((m) => ({ id: m.id, label: m.label, description: m.description, available: true, minPlan: "PRO" }));
  const options = [auto, ...(modes ?? PUBLIC), ...modelOptions, ...keyOptions];
  // A saved mode the plan doesn't include falls back to Auto (the server would refuse it).
  const chosen = options.find((o) => o.id === value && o.available) ?? auto;
  // A chosen own key that was turned off or deleted (once the list has loaded): back to Auto,
  // so the next request runs on Codaq's models instead of being refused.
  useEffect(() => {
    if (byok && value.startsWith("byok:") && !byok.some((k) => `byok:${k.provider}` === value)) onChange("auto");
  }, [byok, value, onChange]);

  useLayoutEffect(() => {
    if (!open || !menu.current) return;
    const gap = 12;
    const box = menu.current.getBoundingClientRect();
    const left = box.left - shift;
    const right = left + box.width;
    const next = left < gap ? gap - left : right > window.innerWidth - gap ? window.innerWidth - gap - right : 0;
    if (next !== shift) setShift(next);
  }, [open, shift]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative min-w-0 shrink">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={chosen.label}
        className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full border border-line bg-obsidian/60 px-3 py-1.5 text-xs font-medium text-white transition hover:border-pink/60"
      >
        <span className="relative flex size-2 shrink-0">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-pink opacity-60" />
          <span className="relative inline-flex size-2 rounded-full bg-pink" />
        </span>
        <span className="min-w-0 truncate whitespace-nowrap">{chosen.label}</span>
        <ChevronDown className={cn("size-3.5 shrink-0 text-slate transition", open && "rotate-180")} />
      </button>

      {open && (
        <ul
          ref={menu}
          role="listbox"
          aria-label="AI mode"
          style={{ transform: shift ? `translateX(${shift}px)` : undefined }}
          className={cn(
            "absolute z-30 max-h-[70vh] w-[min(20rem,calc(100vw-1.5rem))] overflow-y-auto rounded-xl border border-line bg-charcoal p-1 shadow-2xl shadow-black/60",
            align === "right" ? "right-0" : "left-0",
            direction === "up" ? "bottom-full mb-2" : "top-full mt-2",
          )}
        >
          {options.map((o, i) => {
            const Icon = o.id.startsWith("byok:") ? KeyRound : modelOptions.some((m) => m.id === o.id) ? Cpu : (ICONS[o.id] ?? Gauge);
            const lock = o.available ? null : o.minPlan;
            const selected = o.id === chosen.id;
            return (
              <li key={o.id}>
                {i === 1 && <p className="border-t border-line-soft px-2.5 pt-2 pb-1 text-[11px] font-medium text-slate">Or choose how hard Codaq works</p>}
                {modelOptions.length > 0 && i === 1 + (modes ?? PUBLIC).length && <p className="border-t border-line-soft px-2.5 pt-2 pb-1 text-[11px] font-medium text-slate">Or pick a model on your plan</p>}
                {keyOptions.length > 0 && i === 1 + (modes ?? PUBLIC).length + modelOptions.length && <p className="border-t border-line-soft px-2.5 pt-2 pb-1 text-[11px] font-medium text-slate">Your API keys</p>}
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    setOpen(false);
                    // A locked mode explains what the upgrade unlocks instead of doing nothing.
                    if (lock) return setUnlock(o);
                    onChange(o.id as ModeChoice);
                  }}
                  className={cn("flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition hover:bg-white/5", lock && "opacity-70", selected && "bg-pink/10")}
                >
                  {modelOptions.some((m) => m.id === o.id) ? <ModelLogo name={o.label} className="size-5 rounded" /> : <Icon className="mt-0.5 size-4 shrink-0 text-pink" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-white">
                      {o.label}
                      {o.id === "auto" && <span className="ml-1.5 text-[10px] font-normal text-slate">default</span>}
                    </span>
                    <span className="line-clamp-2 block text-xs leading-snug text-slate">{o.description}</span>
                    {lock && <span className="sr-only">Needs {PLANS[lock as PlanId]?.name ?? lock}. Opens what it unlocks.</span>}
                  </span>
                  {lock ? (
                    <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full bg-pink/15 px-2 py-0.5 text-[10px] font-semibold text-pink">
                      <Lock className="size-3" /> {PLANS[lock as PlanId]?.shortName ?? lock}
                    </span>
                  ) : (
                    selected && <Check className="mt-0.5 size-4 shrink-0 text-pink" />
                  )}
                </button>
              </li>
            );
          })}
          {modes?.some((m) => !m.available) && (
            <li className="border-t border-line-soft px-3 pt-2 pb-1.5 text-xs text-slate">
              <Link href="/billing" className="text-pink hover:underline" onClick={() => setOpen(false)}>
                Upgrade
              </Link>{" "}
              to unlock {noModes ? "Codaq modes" : "more modes"}.
            </li>
          )}
        </ul>
      )}
      {unlock && <UnlockDialog mode={unlock.label} plan={unlock.minPlan as PlanId} currentPlan={currentPlan} models={unlock.models ?? []} onClose={() => setUnlock(null)} />}
    </div>
  );
}
