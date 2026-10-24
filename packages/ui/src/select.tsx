"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "./cn";

export interface SelectOption<V extends string = string> {
  value: V;
  label: string;
  description?: string;
}

/**
 * Styled dropdown that replaces the native <select>. Native selects open the phone's
 * system picker sheet, which doesn't match the app; this one stays in the page, works with
 * the keyboard (arrows, Home/End, Enter, Escape, type-to-jump) and follows the listbox
 * ARIA pattern so screen readers announce it like a select.
 */
export function Select<V extends string>({
  value,
  onChange,
  options,
  label,
  hideLabel,
  placeholder = "Select…",
  className,
  buttonClassName,
  size = "md",
  disabled,
  id,
}: {
  value: V;
  onChange: (value: V) => void;
  options: SelectOption<V>[];
  label: string;
  hideLabel?: boolean;
  placeholder?: string;
  className?: string;
  buttonClassName?: string;
  size?: "sm" | "md";
  disabled?: boolean;
  id?: string;
}) {
  const auto = useId();
  const buttonId = id ?? `${auto}-button`;
  const listId = `${auto}-list`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [up, setUp] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const selected = options.find((o) => o.value === value);

  const openList = useCallback(() => {
    if (disabled) return;
    const idx = Math.max(0, options.findIndex((o) => o.value === value));
    setActive(idx);
    // Open upwards when there isn't room below (e.g. a field near the bottom of a phone screen).
    const rect = button.current?.getBoundingClientRect();
    if (rect) setUp(window.innerHeight - rect.bottom < Math.min(280, options.length * 44 + 16) && rect.top > window.innerHeight - rect.bottom);
    setOpen(true);
  }, [disabled, options, value]);

  const close = useCallback((focusButton = true) => {
    setOpen(false);
    if (focusButton) button.current?.focus();
  }, []);

  const choose = (i: number) => {
    const o = options[i];
    if (o) onChange(o.value);
    close();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener("pointerdown", onDown);
    list.current?.focus();
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, close]);

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") setActive((a) => Math.min(options.length - 1, a + 1));
    else if (e.key === "ArrowUp") setActive((a) => Math.max(0, a - 1));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(options.length - 1);
    else if (e.key === "Enter" || e.key === " ") choose(active);
    else if (e.key === "Escape") close();
    else if (e.key === "Tab") return close(false);
    else if (e.key.length === 1) {
      const now = Date.now();
      typed.current = { text: now - typed.current.at < 700 ? typed.current.text + e.key.toLowerCase() : e.key.toLowerCase(), at: now };
      const i = options.findIndex((o) => o.label.toLowerCase().startsWith(typed.current.text));
      if (i >= 0) setActive(i);
    } else return;
    e.preventDefault();
  };

  return (
    <div ref={root} className={cn("relative", className)}>
      <label htmlFor={buttonId} className={cn("mb-1.5 block text-xs font-medium text-slate-2", hideLabel && "sr-only")}>
        {label}
      </label>
      <button
        ref={button}
        id={buttonId}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => (open ? close() : openList())}
        onKeyDown={(e) => {
          if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
            e.preventDefault();
            openList();
          }
        }}
        className={cn(
          "flex w-full items-center justify-between gap-2 rounded-xl border border-line bg-obsidian text-left text-white transition outline-none hover:border-slate/50 focus-visible:border-pink/70 disabled:opacity-50",
          size === "sm" ? "px-3 py-1.5 text-sm" : "px-3.5 py-2.5 text-base sm:text-sm",
          open && "border-pink/70",
          buttonClassName,
        )}
      >
        <span className={cn("truncate", !selected && "text-slate/70")}>{selected?.label ?? placeholder}</span>
        <ChevronDown className={cn("size-4 shrink-0 text-slate transition", open && "rotate-180")} />
      </button>
      {open && (
        <ul
          ref={list}
          id={listId}
          role="listbox"
          tabIndex={-1}
          aria-labelledby={buttonId}
          aria-activedescendant={`${auto}-opt-${active}`}
          onKeyDown={onListKey}
          className={cn(
            "absolute right-0 left-0 z-[70] max-h-72 min-w-[12rem] overflow-y-auto rounded-xl border border-line bg-charcoal-2 p-1 shadow-2xl shadow-black/60 outline-none",
            up ? "bottom-full mb-1.5" : "top-full mt-1.5",
          )}
        >
          {options.map((o, i) => {
            const isSel = o.value === value;
            return (
              <li
                key={o.value}
                id={`${auto}-opt-${i}`}
                data-index={i}
                role="option"
                aria-selected={isSel}
                onPointerEnter={() => setActive(i)}
                onClick={() => choose(i)}
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-lg px-3 py-2.5 text-sm transition select-none",
                  i === active ? "bg-white/[0.07] text-white" : "text-slate-2",
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{o.label}</span>
                  {o.description && <span className="mt-0.5 block text-xs text-slate">{o.description}</span>}
                </span>
                <Check className={cn("mt-0.5 size-4 shrink-0 text-pink", isSel ? "opacity-100" : "opacity-0")} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Accessible on/off switch (role="switch"). */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition disabled:opacity-50",
        checked ? "border-pink bg-pink" : "border-line bg-white/[0.06]",
      )}
    >
      <span className={cn("inline-block size-4.5 rounded-full bg-white shadow transition", checked ? "translate-x-[22px]" : "translate-x-[3px]")} />
    </button>
  );
}
