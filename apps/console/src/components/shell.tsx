"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Activity, LogOut, Menu, ScrollText, ShieldAlert, Users, X } from "lucide-react";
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
  const { staff, stage } = useStaff();
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const prod = stage === "prod";

  // Close the phone menu whenever the page changes.
  useEffect(() => setMenuOpen(false), [pathname]);

  return (
    <div className="flex min-h-dvh">
      {/* Desktop: fixed sidebar. Phones/tablets: top bar + slide-over menu. */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-line-soft bg-charcoal lg:flex">
        <SidebarContent prod={prod} stage={stage} />
      </aside>

      {menuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Console menu">
          <button type="button" aria-label="Close menu" className="absolute inset-0 bg-black/60" onClick={() => setMenuOpen(false)} />
          <aside className="relative flex h-full w-72 max-w-[85vw] flex-col border-r border-line-soft bg-charcoal">
            <button type="button" onClick={() => setMenuOpen(false)} aria-label="Close menu" className="absolute top-4 right-3 rounded-md p-1.5 text-slate hover:text-white">
              <X className="size-5" />
            </button>
            <SidebarContent prod={prod} stage={stage} />
          </aside>
        </div>
      )}

      <main className="min-w-0 flex-1">
        <div className="flex h-14 items-center gap-3 border-b border-line-soft px-4 lg:hidden">
          <button type="button" onClick={() => setMenuOpen(true)} aria-label="Open menu" aria-expanded={menuOpen} className="-ml-1 rounded-md p-1.5 text-slate-2 hover:text-white">
            <Menu className="size-5" />
          </button>
          <LogoMark className="size-6" glow={false} />
          <span className="font-wordmark text-sm font-extrabold text-white">Codaq Console</span>
          <EnvBadge prod={prod} stage={stage} className="ml-auto" />
        </div>
        <header className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-line-soft px-4 py-2.5 sm:px-6">
          <h1 className="text-base font-semibold text-white">{title}</h1>
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        </header>
        <div className="p-4 sm:p-6">{children}</div>
      </main>
    </div>
  );
}

function EnvBadge({ prod, stage, className }: { prod: boolean; stage: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex rounded-md px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase",
        prod ? "bg-danger/15 text-danger" : "bg-warning/15 text-warning",
        className,
      )}
      title="Environment"
    >
      {prod ? "Production" : stage}
    </span>
  );
}

function SidebarContent({ prod, stage }: { prod: boolean; stage: string }) {
  const { staff, logout } = useStaff();
  const pathname = usePathname();
  return (
    <>
      <div className="flex items-center gap-2.5 px-5 py-5">
        <LogoMark className="size-7" glow={false} />
        <div className="leading-tight">
          <p className="font-wordmark text-base font-extrabold text-white">Codaq</p>
          <p className="text-[10px] font-semibold tracking-[0.2em] text-slate uppercase">Console</p>
        </div>
      </div>
      <div className="px-4">
        <EnvBadge prod={prod} stage={stage} />
      </div>
      <nav className="mt-5 flex-1 space-y-0.5 px-3" aria-label="Console">
        {NAV.filter((n) => !n.adminOnly || can.audit(staff.role)).map(({ href, label, icon: Icon }) => {
          const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              className={cn(
                "flex items-center gap-2.5 rounded-lg px-3 py-2.5 transition",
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
    </>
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
