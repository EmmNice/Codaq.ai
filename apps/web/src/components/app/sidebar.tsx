"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import {
  ChevronDown,
  CreditCard,
  FolderGit2,
  GitBranch as Github,
  Home,
  Library,
  LogOut,
  Menu,
  Plus,
  Rocket,
  Settings,
  ShieldCheck,
  X,
} from "lucide-react";
import { formatUsd } from "@codaq/core";
import { Logo } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { cn } from "@codaq/ui";
import { NewProjectDialog } from "./new-project";

const NAV = [
  { href: "/home", label: "Home", icon: Home },
  { href: "/projects", label: "Library", icon: Library },
  { href: "/deployments", label: "Deployments", icon: Rocket },
  { href: "/integrations", label: "Integrations", icon: Github },
  { href: "/settings", label: "Security", icon: ShieldCheck },
];

export function Sidebar() {
  const { me, projects, logout } = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const pct = me.periodCreditsMicro > 0 ? Math.min(100, (me.balanceMicro / me.periodCreditsMicro) * 100) : 0;

  const content = (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-4 pt-4 pb-3">
        <Link href="/home" aria-label="Codaq home">
          <Logo markClassName="size-7" textClassName="text-lg" />
        </Link>
        <button className="btn-ghost p-1.5 lg:hidden" onClick={() => setOpen(false)} aria-label="Close menu">
          <X className="size-4" />
        </button>
      </div>

      <div className="px-3">
        <button
          type="button"
          className="flex w-full items-center gap-2.5 rounded-xl border border-line-soft bg-obsidian px-3 py-2 text-left transition hover:border-line"
          title="Team workspaces are available on Scale"
        >
          <span className="flex size-7 items-center justify-center rounded-lg bg-pink/15 text-xs font-bold text-pink">
            {(me.name ?? me.email).charAt(0).toUpperCase()}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-white">Personal Workspace</span>
            <span className="block truncate text-xs text-slate">{me.email}</span>
          </span>
          <ChevronDown className="size-4 text-slate" />
        </button>

        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" onClick={() => setNewOpen(true)} className="btn-primary px-3 py-2 text-xs">
            <Plus className="size-4" /> New Project
          </button>
          <Link href="/integrations" className="btn-outline px-3 py-2 text-xs">
            <FolderGit2 className="size-4" /> Import
          </Link>
        </div>
      </div>

      <nav className="mt-4 space-y-0.5 px-3" aria-label="App">
        {NAV.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            onClick={() => setOpen(false)}
            className={cn(
              "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition",
              pathname === href ? "bg-white/[0.06] text-white" : "text-slate-2 hover:bg-white/[0.04] hover:text-white",
            )}
          >
            <Icon className={cn("size-4", pathname === href ? "text-pink" : "text-slate")} />
            {label}
          </Link>
        ))}
      </nav>

      <div className="mt-5 min-h-0 flex-1 overflow-y-auto px-3">
        <p className="px-3 pb-2 text-[11px] font-semibold tracking-wider text-slate uppercase">Recent projects</p>
        {projects.length === 0 ? (
          <p className="px-3 text-xs text-slate/80">No projects yet.</p>
        ) : (
          <ul className="space-y-0.5">
            {projects.slice(0, 12).map((p) => (
              <li key={p.projectId}>
                <Link
                  href={`/workspace?p=${p.projectId}`}
                  onClick={() => setOpen(false)}
                  className="block truncate rounded-lg px-3 py-1.5 text-sm text-slate-2 transition hover:bg-white/[0.04] hover:text-white"
                >
                  {p.name}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-2 p-3">
        <div className="rounded-xl border border-line-soft bg-obsidian p-3.5">
          <div className="flex items-baseline justify-between">
            <span className="text-xs text-slate">{me.plan === "FREE" ? "Free credits" : `${me.plan[0]}${me.plan.slice(1).toLowerCase()} plan`}</span>
            <span className="font-mono text-sm text-white tabular-nums">{formatUsd(me.balanceMicro)}</span>
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-line">
            <div className="h-full rounded-full bg-pink shadow-[0_0_10px_rgb(255_19_240/0.8)]" style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-1.5 text-[11px] text-slate">remaining of {formatUsd(me.periodCreditsMicro)}</p>
          <Link href="/billing" className="btn-primary mt-3 w-full py-2 text-xs">
            <CreditCard className="size-3.5" /> Upgrade Plan
          </Link>
        </div>
        <div className="flex gap-1">
          <Link href="/settings" className="btn-ghost flex-1 justify-start px-3 py-2 text-xs">
            <Settings className="size-3.5" /> Settings
          </Link>
          <button type="button" onClick={logout} className="btn-ghost px-3 py-2 text-xs" aria-label="Log out">
            <LogOut className="size-3.5" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <button
        className="btn-outline fixed top-3 left-3 z-40 p-2 lg:hidden"
        onClick={() => setOpen(true)}
        aria-label="Open menu"
      >
        <Menu className="size-4" />
      </button>
      <aside className="hidden w-64 shrink-0 border-r border-line-soft bg-charcoal lg:block">{content}</aside>
      {open && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/60" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 border-r border-line-soft bg-charcoal">{content}</aside>
        </div>
      )}
      <NewProjectDialog
        open={newOpen}
        onClose={() => setNewOpen(false)}
        onCreated={(id) => {
          setNewOpen(false);
          router.push(`/workspace?p=${id}`);
        }}
      />
    </>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-dvh overflow-hidden bg-obsidian">
      <Sidebar />
      <main className="min-w-0 flex-1 overflow-y-auto">{children}</main>
    </div>
  );
}
