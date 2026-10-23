"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, LogOut, ScrollText, ShieldAlert, Users } from "lucide-react";
import { cn, LogoMark } from "@codaq/ui";
import { can } from "@/lib/admin-api";
import { useStaff } from "./staff-session";

const NAV = [
  { href: "/", label: "Overview", icon: Activity },
  { href: "/users", label: "Users", icon: Users },
  { href: "/fraud", label: "FraudShield", icon: ShieldAlert },
  { href: "/audit", label: "Audit log", icon: ScrollText, adminOnly: true },
];

export function Shell({ title, actions, children }: { title: string; actions?: React.ReactNode; children: React.ReactNode }) {
  const { staff, stage, logout } = useStaff();
  const pathname = usePathname();
  const prod = stage === "prod";

  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 flex h-dvh w-60 shrink-0 flex-col border-r border-line-soft bg-charcoal">
        <div className="flex items-center gap-2.5 px-5 py-5">
          <LogoMark className="size-7" glow={false} />
          <div className="leading-tight">
            <p className="font-wordmark text-base font-extrabold text-white">Codaq</p>
            <p className="text-[10px] font-semibold tracking-[0.2em] text-slate uppercase">Console</p>
          </div>
        </div>
        <div className="px-4">
          <span
            className={cn(
              "inline-flex rounded-md px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase",
              prod ? "bg-danger/15 text-danger" : "bg-warning/15 text-warning",
            )}
            title="Environment"
          >
            {prod ? "Production" : stage}
          </span>
        </div>
        <nav className="mt-5 flex-1 space-y-0.5 px-3" aria-label="Console">
          {NAV.filter((n) => !n.adminOnly || can.audit(staff.role)).map(({ href, label, icon: Icon }) => {
            const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                className={cn(
                  "flex items-center gap-2.5 rounded-lg px-3 py-2 transition",
                  active ? "bg-white/[0.06] text-white" : "text-slate-2 hover:bg-white/[0.04] hover:text-white",
                )}
              >
                <Icon className={cn("size-4", active ? "text-pink" : "text-slate")} />
                {label}
              </Link>
            );
          })}
        </nav>
        <div className="border-t border-line-soft p-4">
          <p className="truncate text-xs text-white">{staff.email}</p>
          <p className="mt-0.5 text-[11px] text-slate">{staff.role}</p>
          <button type="button" onClick={() => void logout()} className="btn-ghost mt-3 w-full justify-start px-2 py-1.5 text-xs">
            <LogOut className="size-3.5" /> Sign out
          </button>
        </div>
      </aside>
      <main className="min-w-0 flex-1">
        <header className="flex h-14 items-center justify-between border-b border-line-soft px-6">
          <h1 className="text-base font-semibold text-white">{title}</h1>
          <div className="flex items-center gap-2">{actions}</div>
        </header>
        <div className="p-6">{children}</div>
      </main>
    </div>
  );
}

export function Card({ title, children, className, actions }: { title?: string; children: React.ReactNode; className?: string; actions?: React.ReactNode }) {
  return (
    <section className={cn("rounded-xl border border-line-soft bg-charcoal", className)}>
      {title && (
        <div className="flex items-center justify-between border-b border-line-soft px-4 py-3">
          <h2 className="text-xs font-semibold tracking-wider text-slate uppercase">{title}</h2>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

const STATUS_STYLE: Record<string, string> = {
  ACTIVE: "border-success/40 text-success",
  FLAGGED_FOR_FRAUD: "border-warning/50 text-warning",
  PAUSED: "border-warning/50 text-warning",
  SUSPENDED: "border-danger/40 text-danger",
  BANNED: "border-danger/60 bg-danger/10 text-danger",
  OPEN: "border-warning/50 text-warning",
  RESOLVED: "border-line text-slate",
};

export function StatusPill({ value }: { value: string }) {
  return (
    <span className={cn("inline-flex rounded-full border px-2 py-0.5 text-[11px] whitespace-nowrap", STATUS_STYLE[value] ?? "border-line text-slate-2")}>
      {value.replace(/_/g, " ").toLowerCase()}
    </span>
  );
}
