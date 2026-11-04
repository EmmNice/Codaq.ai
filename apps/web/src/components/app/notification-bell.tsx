"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, CreditCard, Download, Mail, Sparkles } from "lucide-react";
import type { AppNotification } from "@codaq/core";
import { cn } from "@codaq/ui";
import { notificationsApi } from "@/lib/notify-prefs";
import { timeAgo } from "@/lib/time";

const ICON = { payment: CreditCard, agent_run: CreditCard, Sparkles, export_ready: Download, recap: Mail, system: Bell } as const;

/** Notification center: agent runs, export links, weekly recaps. Checks every minute. */
export function NotificationBell({ align = "left" }: { align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AppNotification[] | null>(null);
  const [unread, setUnread] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    const r = await notificationsApi.list().catch(() => null);
    if (!r) return;
    setItems(r.items);
    setUnread(r.unread);
  }, []);

  useEffect(() => {
    // Polling an external source; state is set when it answers.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 60_000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && unread) {
      setUnread(0);
      void notificationsApi.read().then(load);
    }
  };

  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={toggle} className="btn-ghost relative p-2" aria-label={unread ? `Notifications, ${unread} new` : "Notifications"} aria-expanded={open}>
        <Bell className="size-[18px]" strokeWidth={1.75} />
        {unread > 0 && <span className="absolute top-1 right-1 flex min-w-4 items-center justify-center rounded-full bg-pink px-1 text-[10px] leading-4 font-semibold text-white">{unread > 9 ? "9+" : unread}</span>}
      </button>
      {open && (
        <div className={cn("absolute top-full z-50 mt-2 w-[min(22rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl border border-line bg-charcoal shadow-2xl shadow-black/60", align === "right" ? "right-0" : "left-0")}>
          <p className="border-b border-line-soft px-4 py-2.5 text-sm font-semibold text-white">Notifications</p>
          <ul className="max-h-[60vh] overflow-y-auto">
            {items === null ? (
              <li className="px-4 py-6 text-center text-sm text-slate">Loading…</li>
            ) : items.length === 0 ? (
              <li className="px-4 py-8 text-center text-sm text-slate">Nothing yet. You&apos;ll see finished agent tasks, exports and your weekly recap here.</li>
            ) : (
              items.map((n) => {
                const Icon = ICON[n.kind] ?? Bell;
                const body = (
                  <span className="flex gap-3 px-4 py-3">
                    <Icon className="mt-0.5 size-4 shrink-0 text-pink" />
                    <span className="min-w-0 flex-1">
                      <span className={cn("block text-sm", n.read ? "text-slate-2" : "font-medium text-white")}>{n.title}</span>
                      <span className="mt-0.5 line-clamp-2 block text-xs text-slate">{n.body}</span>
                      <span className="mt-1 block text-[11px] text-slate/80">{timeAgo(n.createdAt)}</span>
                    </span>
                  </span>
                );
                return (
                  <li key={n.id} className="border-b border-line-soft last:border-0">
                    {n.url ? (
                      <Link href={n.url} onClick={() => setOpen(false)} className="block hover:bg-white/[0.03]">
                        {body}
                      </Link>
                    ) : (
                      body
                    )}
                  </li>
                );
              })
            )}
          </ul>
          <Link href="/settings?tab=notifications" onClick={() => setOpen(false)} className="block border-t border-line-soft px-4 py-2.5 text-xs text-pink hover:underline">
            Notification settings
          </Link>
        </div>
      )}
    </div>
  );
}
