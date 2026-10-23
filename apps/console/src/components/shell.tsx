"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Activity, Bot, Boxes, Cpu, CreditCard, HandCoins, LifeBuoy, LogOut, Menu, ScrollText, Settings, ShieldAlert, ShieldCheck, Sparkles, Users, X } from "lucide-react";
import { cn, LogoMark } from "@codaq/ui";
import { can } from "@/lib/admin-api";
import { useStaff } from "./staff-session";
import { Pill } from "./ui";

import type { Permission } from "@codaq/core";

// Each item declares the permission needed to see it, so every role sees only its own features.
const NAV: { href: string; label: string; icon: typeof Activity; group: string; perm: Permission | Permission[] }[] = [
  { href: "/", label: "Overview", icon: Activity, group: "Monitor", perm: "analytics:read" },
  { href: "/users", label: "Users", icon: Users, group: "Monitor", perm: "users:read" },
  { href: "/support", label: "Support inbox", icon: LifeBuoy, group: "Monitor", perm: "support:read" },
  { href: "/ai", label: "AI operations", icon: Sparkles, group: "AI", perm: "ai:read" },
  { href: "/agent", label: "Agent monitoring", icon: Bot, group: "AI", perm: "ai:read" },
  { href: "/runtime", label: "Runtime & previews", icon: Cpu, group: "Platform", perm: "runtime:read" },
  { href: "/projects", label: "Projects & deployments", icon: Boxes, group: "Platform", perm: "projects:read" },
  { href: "/billing", label: "Billing & credits", icon: CreditCard, group: "Business", perm: "billing:read" },
  { href: "/credits", label: "Credit allocations", icon: HandCoins, group: "Business", perm: ["credit:request", "credit:approve"] },
  { href: "/security", label: "FraudShield & security", icon: ShieldAlert, group: "Business", perm: "fraud:read" },
  { href: "/audit", label: "Audit log", icon: ScrollText, group: "Admin", perm: "audit:read" },
  { href: "/settings", label: "Platform settings", icon: Settings, group: "Admin", perm: "settings:read" },
  { href: "/staff", label: "Staff & access", icon: ShieldCheck, group: "Admin", perm: "staff:manage" },
];

export function Shell({ title, actions, children }: { title: string; actions?: React.ReactNode; children: React.ReactNode }) {
  const { staff, stage } = useStaff();
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const prod = stage === "prod";

  // Close the phone menu whenever the page changes (intentional reset on route change).
  // eslint-disable-next-line react-hooks/set-state-in-effect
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
          <LogoMark className="size-6" glow={false} tone="console" />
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
        <LogoMark className="size-7" glow={false} tone="console" />
        <div className="leading-tight">
          <p className="font-wordmark text-base font-extrabold text-white">Codaq</p>
          <p className="text-[10px] font-semibold tracking-[0.2em] text-slate uppercase">Console</p>
        </div>
      </div>
      <div className="px-4">
        <EnvBadge prod={prod} stage={stage} />
      </div>
      <nav className="mt-4 flex-1 space-y-0.5 overflow-y-auto px-3 pb-3" aria-label="Console">
        {NAV.filter((n) => can.has(staff.role, n.perm)).map(({ href, label, icon: Icon, group }, i, list) => {
          const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
          return (
            <div key={href}>
            {group !== list[i - 1]?.group && <p className="px-3 pt-3 pb-1 text-[10px] font-semibold tracking-[0.14em] text-slate/70 uppercase">{group}</p>}
            <Link
              key={href}
              href={href}
              className={cn(
                "flex items-center gap-2.5 rounded-lg px-3 py-2 transition",
                active ? "bg-accent/12 text-white" : "text-slate-2 hover:bg-white/[0.04] hover:text-white",
              )}
            >
              <Icon className={cn("size-4", active ? "text-accent" : "text-slate")} />
              {label}
            </Link>
            </div>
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

// Shared building blocks live in ./ui; re-exported here for older imports.
export { Card } from "./ui";

export function StatusPill({ value }: { value: string }) {
  return <Pill value={value} />;
}
