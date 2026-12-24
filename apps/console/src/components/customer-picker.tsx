"use client";

import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { cn } from "@codaq/ui";
import { adminApi, type UserSummary } from "@/lib/admin-api";
import { inputClass, Pill } from "@/components/ui";

/**
 * Pick a customer from the list instead of typing their ID: shows the newest customers on focus and
 * filters by name, username, email or customer ID as you type. `value` is what the form sends (the
 * customer ID when they have one, otherwise their email), so the API needs no change.
 */
export function CustomerPicker({ value, onChange, placeholder = "Search customers by name or email" }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<UserSummary | null>(null);
  const [results, setResults] = useState<UserSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    const t = setTimeout(() => {
      setLoading(true);
      adminApi
        .users({ q: query.trim() || undefined })
        .then((r) => live && setResults(r.users.slice(0, 25)))
        .catch(() => live && setResults([]))
        .finally(() => live && setLoading(false));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, query]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, []);

  const choose = (u: UserSummary) => {
    setPicked(u);
    setOpen(false);
    setQuery("");
    onChange(u.customerId ?? u.email);
  };

  return (
    <div ref={box} className="relative mt-1.5">
      {picked && value && !open ? (
        <button type="button" onClick={() => setOpen(true)} className={cn(inputClass, "flex items-center gap-2 text-left")}>
          <span className="min-w-0 flex-1 truncate">
            <span className="text-white">{picked.name || picked.email}</span>
            {picked.name && <span className="ml-2 text-xs text-slate">{picked.email}</span>}
          </span>
          <span className="shrink-0 text-xs text-accent-300">Change</span>
        </button>
      ) : (
        <label className="relative block">
          <span className="sr-only">Customer</span>
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate" />
          <input
            value={open ? query : value}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              onChange(e.target.value);
              setPicked(null);
              setOpen(true);
            }}
            placeholder={placeholder}
            role="combobox"
            aria-expanded={open}
            aria-controls="customer-picker-list"
            className={cn(inputClass, "pl-9")}
          />
        </label>
      )}
      {open && (
        <ul id="customer-picker-list" role="listbox" className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border border-line bg-charcoal shadow-2xl">
          {loading && results.length === 0 && <li className="px-3 py-2 text-xs text-slate">Loading customers…</li>}
          {!loading && results.length === 0 && <li className="px-3 py-2 text-xs text-slate">No customers match.</li>}
          {results.map((u) => (
            <li key={u.sub} role="option" aria-selected={picked?.sub === u.sub}>
              <button type="button" onClick={() => choose(u)} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-white/[0.05]">
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-white/[0.06] text-xs font-semibold text-white">{(u.name || u.email).charAt(0).toUpperCase()}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-white">{u.name || u.email}</span>
                  <span className="block truncate text-[11px] text-slate">
                    {u.name ? `${u.email} · ` : ""}
                    {u.customerId ?? "no ID yet"}
                  </span>
                </span>
                <span className="shrink-0 text-[11px] text-slate">{u.plan}</span>
                <Pill value={u.status} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
