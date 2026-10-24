"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, Code2, Globe, LayoutTemplate, Loader2, Paperclip, Smartphone } from "lucide-react";
import { ModelPicker, type ModelChoice } from "@/components/prompt/model-picker";
import { useModelChoice } from "@/lib/agent-prefs";
import { cn, LogoMark } from "@codaq/ui";

export const CATEGORIES = [
  { id: "fullstack", label: "Full-Stack", icon: Globe, example: "Build a CRM with contacts, deals pipeline and login" },
  { id: "mobile", label: "Mobile", icon: Smartphone, example: "Create a habit tracker mobile app with streaks" },
  { id: "api", label: "API Backend", icon: Code2, example: "Generate a REST API for orders with auth and Postgres" },
  { id: "ui", label: "UI & Landing Pages", icon: LayoutTemplate, example: "Design a landing page for a B2B analytics product" },
] as const;

const DEFAULT_PLACEHOLDERS = [
  "An online store with a cart and Stripe checkout…",
  "A billing dashboard for my SaaS…",
  "A CRM with a deals pipeline…",
  "A booking page for a hair salon…",
  "An internal admin panel for my team…",
];

/** Typewriter that cycles through placeholder examples. Pauses when the user has typed. */
function useTypewriter(phrases: readonly string[], active: boolean) {
  const [text, setText] = useState("");
  useEffect(() => {
    if (!active) return;
    let phrase = 0;
    let i = 0;
    let deleting = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const target = phrases[phrase % phrases.length] ?? "";
      if (!deleting) {
        i++;
        setText(target.slice(0, i));
        if (i >= target.length) {
          deleting = true;
          timer = setTimeout(tick, 1800);
          return;
        }
        timer = setTimeout(tick, 38);
      } else {
        i -= 2;
        setText(target.slice(0, Math.max(0, i)));
        if (i <= 0) {
          deleting = false;
          phrase++;
          timer = setTimeout(tick, 350);
          return;
        }
        timer = setTimeout(tick, 18);
      }
    };
    timer = setTimeout(tick, 400);
    return () => clearTimeout(timer);
  }, [phrases, active]);
  return text;
}

export function PromptBox({
  onSubmit,
  submitLabel = "Generate App",
  placeholders = DEFAULT_PLACEHOLDERS,
  showCategories = true,
  autoFocus = false,
  busy = false,
  initialPrompt = "",
  initialModel = "auto",
  quickActions,
  className,
  showModelPicker = true,
}: {
  onSubmit: (v: { prompt: string; model: ModelChoice; category?: string }) => void | Promise<void>;
  submitLabel?: string;
  placeholders?: readonly string[];
  showCategories?: boolean;
  autoFocus?: boolean;
  busy?: boolean;
  initialPrompt?: string;
  initialModel?: ModelChoice;
  quickActions?: readonly string[];
  className?: string;
  /** The public home page shows "Codaq" instead of the model list (people choose models after signing in). */
  showModelPicker?: boolean;
}) {
  const [prompt, setPrompt] = useState(initialPrompt);
  const [savedModel, setModel] = useModelChoice();
  const model: ModelChoice = initialModel !== "auto" ? initialModel : savedModel;
  const [category, setCategory] = useState<string | undefined>();
  const [focused, setFocused] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const typed = useTypewriter(placeholders, prompt.length === 0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [prompt]);

  const canSubmit = prompt.trim().length >= 3 && !busy;

  const submit = () => {
    if (!canSubmit) {
      ref.current?.focus();
      return;
    }
    void onSubmit({ prompt: prompt.trim(), model, category });
  };

  return (
    <div className={cn("w-full", className)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className={cn(
          "group relative rounded-2xl border bg-charcoal/90 p-3 text-left backdrop-blur transition-all duration-300",
          focused
            ? "border-pink/70 shadow-[0_0_0_4px_rgb(255_19_240/0.12)]"
            : "border-line shadow-2xl shadow-black/40 hover:border-slate/50",
        )}
      >
        <label htmlFor="codaq-prompt" className="sr-only">
          Describe the app you want to build
        </label>
        <div className="relative">
          <textarea
            id="codaq-prompt"
            ref={ref}
            value={prompt}
            autoFocus={autoFocus}
            rows={2}
            maxLength={8000}
            onChange={(e) => setPrompt(e.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            className="block min-h-[64px] w-full resize-none bg-transparent px-2 py-1.5 text-base text-white outline-none select-text placeholder:text-transparent focus-visible:outline-none sm:text-lg"
            placeholder="Describe your app"
          />
          {prompt.length === 0 && (
            <div aria-hidden className="pointer-events-none absolute inset-0 px-2 py-1.5 text-base text-slate sm:text-lg">
              {typed}
              <span className="ml-0.5 inline-block h-5 w-px translate-y-1 animate-caret bg-pink" />
            </div>
          )}
        </div>

        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {showModelPicker ? (
              <ModelPicker value={model} onChange={setModel} />
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium text-white">
                <LogoMark className="size-3.5" glow={false} /> Codaq
              </span>
            )}
            <button
              type="button"
              className="hidden rounded-full p-2 text-slate transition hover:bg-white/5 hover:text-white sm:inline-flex"
              aria-label="Attach file (coming soon)"
              title="Attach file (coming soon)"
              disabled
            >
              <Paperclip className="size-4" />
            </button>
          </div>
          {/* Stays clickable when empty (it focuses the box): a faded button reads as broken. */}
          <button type="submit" disabled={busy} className="btn-primary shrink-0 rounded-xl px-4 py-2">
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            {submitLabel}
            {!busy && <ArrowRight className="size-4" />}
          </button>
        </div>
      </form>

      {showCategories && (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {CATEGORIES.map(({ id, label, icon: Icon, example }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setCategory(id);
                setPrompt(example);
                ref.current?.focus();
              }}
              className={cn(
                "inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm transition",
                category === id
                  ? "border-white bg-white text-obsidian"
                  : "border-line text-slate-2 hover:border-slate hover:text-white",
              )}
            >
              <Icon className="size-4" strokeWidth={1.75} />
              {label}
            </button>
          ))}
        </div>
      )}

      {quickActions && quickActions.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2">
          {quickActions.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => {
                setPrompt(q);
                ref.current?.focus();
              }}
              className="rounded-full border border-line-soft bg-charcoal px-3.5 py-1.5 text-xs text-slate-2 transition hover:border-pink/40 hover:text-white"
            >
              {q}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
