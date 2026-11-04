"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  Award,
  Activity,
  BarChart3,
  BookOpen,
  BrainCircuit,
  Boxes,
  Briefcase,
  Cpu,
  CreditCard,
  HandCoins,
  Layers,
  LifeBuoy,
  LogOut,
  Menu,
  Repeat,
  ScrollText,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Users,
  X,
  Mail,
  Send,
} from "lucide-react";
import { cn, LogoMark } from "@codaq/ui";
import { can, roleLabel } from "@/lib/admin-api";
import { useStaff } from "./staff-session";
import { Pill } from "./ui";

import type { Permission } from "@codaq/core";

// Each item declares the permission needed to see it, so every role sees only its own features.
const NAV: { href: string; label: string; icon: typeof Activity; group: string; perm: Permission | Permission[] }[] = [
  { href: "/", label: "Overview", icon: Activity, group: "Overview", perm: "analytics:read" },
  { href: "/users", label: "Customers", icon: Users, group: "Customers", perm: "users:read" },
  { href: "/subscriptions", label: "Subscriptions", icon: Repeat, group: "Customers", perm: "billing:read" },
  { href: "/support", label: "Support inbox", icon: LifeBuoy, group: "Customers", perm: "support:read" },
  { href: "/cases", label: "Cases", icon: Briefcase, group: "Customers", perm: "cases:read" },
  { href: "/email", label: "Email", icon: Mail, group: "Customers", perm: "email:send" },
  { href: "/outreach", label: "Outreach", icon: Send, group: "Customers", perm: "outreach:send" },
  { href: "/ambassadors", label: "Ambassadors", icon: Award, group: "Customers", perm: "support:read" },
  { href: "/knowledge", label: "Knowledge base", icon: BookOpen, group: "Customers", perm: ["kb:write", "support:read"] },
  { href: "/plans", label: "Plans & models", icon: Layers, group: "AI", perm: ["plans:write", "billing:read", "ai:read"] },
  { href: "/usage", label: "AI usage", icon: BarChart3, group: "AI", perm: ["ai:read", "billing:read"] },
  { href: "/ai", label: "AI operations", icon: Sparkles, group: "AI", perm: "ai:read" },
  { href: "/agent", label: "Agent monitoring", icon: BrainCircuit, group: "AI", perm: "ai:read" },
  { href: "/runtime", label: "Runtime & previews", icon: Cpu, group: "Platform", perm: "runtime:read" },
  { href: "/projects", label: "Projects & deployments", icon: Boxes, group: "Platform", perm: "projects:read" },
  { href: "/billing", label: "Billing & credits", icon: CreditCard, group: "Finance", perm: "billing:read" },
  { href: "/credits", label: "Credit allocations", icon: HandCoins, group: "Finance", perm: ["credit:request", "credit:approve"] },
  { href: "/security", label: "FraudShield & security", icon: ShieldAlert, group: "Security", perm: "fraud:read" },
  { href: "/audit", label: "Audit log", icon: ScrollText, group: "Security", perm: "audit:read" },
  { href: "/settings", label: "Platform settings", icon: Settings, group: "Admin", perm: "settings:read" },
  { href: "/staff", label: "Staff & access", icon: ShieldCheck, group: "Admin", perm: "staff:manage" },
];

/** Header search: jumps to Customers with the query (customer ID or email). */
function CustomerSearch({ className, autoFocus, onDone }: { className?: string; autoFocus?: boolean; onDone?: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  return (
    <form
      role="search"
      className={cn("relative", className)}
      onSubmit={(e) => {
        e.preventDefault();
        const v = q.trim();
        if (!v) return;
        router.push(`/users?q=${encodeURIComponent(v)}`);
        setQ("");
        onDone?.();
      }}
    >
      <label className="sr-only" htmlFor={autoFocus ? "customer-search-mobile" : "customer-search"}>
        Find a customer by ID or email
      </label>
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate" />
      <input
        id={autoFocus ? "customer-search-mobile" : "customer-search"}
        type="search"
        value={q}
        autoFocus={autoFocus}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Find a customer: name, email or ID"
        className="w-full rounded-lg border border-line bg-obsidian py-1.5 pr-3 pl-9 text-base text-white outline-none placeholder:text-slate focus:border-accent/70 sm:text-sm"
      />
    </form>
  );
}

export function Shell({ title, actions, children }: { title: string; actions?: React.ReactNode; children: React.ReactNode }) {
  const { staff, stage } = useStaff();
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const canSearch = can.has(staff.role, "users:read");
  const prod = stage === "prod";

  // Close the phone menu whenever the page changes (intentional reset on route change).
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    setMenuOpen(false);
    setSearchOpen(false);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [pathname]);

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
          {canSearch && (
            <button type="button" onClick={() => setSearchOpen((v) => !v)} aria-label="Find a customer" aria-expanded={searchOpen} className="rounded-md p-1.5 text-slate-2 hover:text-white">
              <Search className="size-5" />
            </button>
          )}
        </div>
        {searchOpen && canSearch && (
          <div className="border-b border-line-soft p-3 lg:hidden">
            <CustomerSearch autoFocus onDone={() => setSearchOpen(false)} />
          </div>
        )}
        <div className="hidden h-14 items-center gap-4 border-b border-line-soft px-6 lg:flex">
          {canSearch && <CustomerSearch className="w-full max-w-md" />}
          <div className="ml-auto flex items-center gap-3 text-xs">
            <EnvBadge prod={prod} stage={stage} />
            <span className="text-slate">{staff.name || staff.email}</span>
          </div>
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
        <Link href="/profile" className="block rounded-md hover:bg-white/[0.04]" title="Your profile">
          <p className="truncate text-xs text-white">{staff.name || staff.email}</p>
          {staff.name && <p className="truncate text-[11px] text-slate">{staff.email}</p>}
        </Link>
        <p className="mt-1 inline-flex items-center gap-1.5 rounded-md border border-line-soft px-1.5 py-0.5 text-[11px] text-slate-2" title={staff.role}>
          <ShieldCheck className="size-3 text-accent" /> {roleLabel(staff.role)}
        </p>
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
