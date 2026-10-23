"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  ChevronDown,
  CreditCard,
  Download,
  FileText,
  Layers,
  LifeBuoy,
  Library,
  Lightbulb,
  Menu,
  MoreHorizontal,
  PanelLeftClose,
  Pin,
  PinOff,
  Plus,
  Rocket,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { formatUsd } from "@codaq/core";
import { cn, LogoMark } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { NewProjectDialog } from "./new-project";

const PRIMARY = [
  { href: "/integrations", label: "Import", icon: Download },
  { href: "/projects", label: "Library", icon: Library },
  { href: "/deployments", label: "Deployments", icon: Rocket },
  { href: "/integrations", label: "Integrations", icon: Layers, key: "integrations" },
  { href: "/settings", label: "Security", icon: ShieldCheck },
];

const MORE = [
  { href: "/billing", label: "Plans & billing", icon: CreditCard },
  { href: "/support", label: "Help & support", icon: LifeBuoy },
  { href: "/settings", label: "Settings", icon: Settings },
  { href: "/docs", label: "Documentation", icon: FileText },
];

const PIN_KEY = "codaq:pinned-projects";

function usePinned() {
  const [pinned, setPinned] = useState<string[]>([]);
  useEffect(() => {
    try {
      // Read once on mount; localStorage isn't available during the static build.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPinned(JSON.parse(localStorage.getItem(PIN_KEY) ?? "[]"));
    } catch {
      /* ignore */
    }
  }, []);
  const toggle = (id: string) =>
    setPinned((prev) => {
      const next = prev.includes(id) ? prev.filter((p) => p !== id) : [id, ...prev];
      localStorage.setItem(PIN_KEY, JSON.stringify(next));
      return next;
    });
  return { pinned, toggle };
}

function NavItem({ href, label, icon: Icon, active, onClick }: { href: string; label: string; icon: typeof Library; active: boolean; onClick?: () => void }) {
  return (
    <Link
      href={href}
      onClick={onClick}
      className={cn(
        "flex items-center gap-3 rounded-lg px-3 py-2 text-[15px] transition",
        active ? "bg-white/[0.07] text-white" : "text-slate-2 hover:bg-white/[0.04] hover:text-white",
      )}
    >
      <Icon className="size-[18px] text-slate-2" strokeWidth={1.75} />
      {label}
    </Link>
  );
}

export function Sidebar({ collapsed, onCollapse }: { collapsed: boolean; onCollapse: () => void }) {
  const { me, projects } = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [recentOpen, setRecentOpen] = useState(true);
  const [newOpen, setNewOpen] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const { pinned, toggle } = usePinned();

  const recent = useMemo(() => {
    const list = projects.filter((p) => (query ? p.name.toLowerCase().includes(query.toLowerCase()) : true));
    return [...list.filter((p) => pinned.includes(p.projectId)), ...list.filter((p) => !pinned.includes(p.projectId))].slice(0, 15);
  }, [projects, pinned, query]);

  const displayName = me.name || me.email.split("@")[0]!;
  const close = () => setMobileOpen(false);

  const content = (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-4 pt-4 pb-3">
        <Link href="/home" aria-label="Codaq home" onClick={close}>
          <LogoMark className="size-7" glow={false} />
        </Link>
        <div className="flex items-center gap-1">
          <button type="button" className="btn-ghost p-2" aria-label="Search projects" onClick={() => setQuery((q) => (q === null ? "" : null))}>
            <Search className="size-[18px]" strokeWidth={1.75} />
          </button>
          <button type="button" className="btn-ghost hidden p-2 lg:inline-flex" aria-label="Collapse sidebar" onClick={onCollapse}>
            <PanelLeftClose className="size-[18px]" strokeWidth={1.75} />
          </button>
          <button type="button" className="btn-ghost p-2 lg:hidden" aria-label="Close menu" onClick={close}>
            <X className="size-[18px]" />
          </button>
        </div>
      </div>

      <div className="space-y-2 px-3">
        <button
          type="button"
          className="flex w-full items-center gap-2.5 rounded-full border border-line bg-white/[0.03] py-1.5 pr-3 pl-1.5 text-left transition hover:border-slate/50"
          title="Team workspaces are available on the Scale plan"
        >
          <span className="flex size-7 items-center justify-center rounded-full bg-pink text-xs font-semibold text-white">
            {displayName.charAt(0).toUpperCase()}
          </span>
          <span className="flex-1 truncate text-[15px] text-white">Personal workspace</span>
          <ChevronDown className="size-4 text-slate" />
        </button>
        <button
          type="button"
          onClick={() => setNewOpen(true)}
          className="flex w-full items-center gap-3 rounded-lg border border-line px-3 py-2 text-[15px] text-white transition hover:border-slate/50 hover:bg-white/[0.03]"
        >
          <Plus className="size-[18px]" strokeWidth={1.75} /> New
        </button>
        {query !== null && (
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search projects"
            aria-label="Search projects"
            className="w-full rounded-lg border border-line bg-obsidian px-3 py-2 text-sm text-white outline-none focus:border-pink/60"
          />
        )}
      </div>

      <nav className="mt-2 space-y-0.5 px-3" aria-label="App">
        {PRIMARY.map((n) => (
          <NavItem key={n.key ?? n.label} href={n.href} label={n.label} icon={n.icon} active={pathname === n.href && n.label !== "Import"} onClick={close} />
        ))}
        <button
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
          aria-expanded={moreOpen}
          className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-[15px] text-slate-2 transition hover:bg-white/[0.04] hover:text-white"
        >
          <MoreHorizontal className="size-[18px]" strokeWidth={1.75} /> More
        </button>
        {moreOpen && (
          <div className="ml-4 border-l border-line-soft pl-2">
            {MORE.map((n) => (
              <NavItem key={n.label} {...n} active={pathname === n.href} onClick={close} />
            ))}
          </div>
        )}
      </nav>

      <div className="mt-4 min-h-0 flex-1 overflow-y-auto px-3">
        <button type="button" onClick={() => setRecentOpen((v) => !v)} aria-expanded={recentOpen} className="flex items-center gap-1 px-3 py-1 text-sm text-slate">
          Recent <ChevronDown className={cn("size-3.5 transition", !recentOpen && "-rotate-90")} />
        </button>
        {recentOpen && (
          <ul className="mt-1 space-y-0.5">
            {recent.length === 0 && <li className="px-3 py-1.5 text-sm text-slate/80">No projects yet</li>}
            {recent.map((p) => {
              const isPinned = pinned.includes(p.projectId);
              return (
                <li key={p.projectId} className="group flex items-center rounded-lg transition hover:bg-white/[0.04]">
                  <Link href={`/workspace?p=${p.projectId}`} onClick={close} className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-[15px] text-slate-2 group-hover:text-white">
                    <BookOpen className="size-[18px] shrink-0 text-slate" strokeWidth={1.75} />
                    <span className="truncate">{p.name}</span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => toggle(p.projectId)}
                    aria-label={isPinned ? `Unpin ${p.name}` : `Pin ${p.name}`}
                    className={cn("mr-1 rounded p-1.5 text-slate transition hover:text-white", isPinned ? "opacity-100" : "opacity-0 group-hover:opacity-100")}
                  >
                    {isPinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="space-y-1 p-3">
        <Link href="/billing" onClick={close} className="flex items-center gap-3 rounded-xl border border-line bg-white/[0.03] p-3 transition hover:border-slate/50">
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] text-white">{me.plan === "FREE" ? "Upgrade your plan" : "Manage your plan"}</span>
            <span className="block text-sm text-slate">{formatUsd(me.balanceMicro)} credit left</span>
          </span>
          <span className="flex size-9 items-center justify-center rounded-lg bg-pink text-white">
            <Sparkles className="size-4" />
          </span>
        </Link>
        <Link href="/docs" onClick={close} className="flex items-center gap-3 rounded-lg px-3 py-2 text-[15px] text-slate-2 hover:text-white">
          <Lightbulb className="size-[18px]" strokeWidth={1.75} /> Learn more
        </Link>
        <Link href="/settings" onClick={close} className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-white/[0.04]">
          <span className="flex size-7 items-center justify-center rounded-full bg-pink text-xs font-semibold text-white">{displayName.charAt(0).toUpperCase()}</span>
          <span className="flex-1 truncate text-[15px] text-white">{displayName}</span>
          <Settings className="size-[18px] text-slate" strokeWidth={1.75} />
        </Link>
      </div>
    </div>
  );

  return (
    <>
      {collapsed ? null : <aside className="hidden w-72 shrink-0 border-r border-line-soft bg-charcoal lg:block">{content}</aside>}
      <button className="btn-ghost fixed top-3 left-3 z-40 p-2 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
        <Menu className="size-5" />
      </button>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/60" onClick={close} />
          <aside className="absolute inset-y-0 left-0 w-[85%] max-w-80 border-r border-line-soft bg-charcoal">{content}</aside>
        </div>
      )}
      <NewProjectDialog
        open={newOpen}
        onClose={() => setNewOpen(false)}
        onCreated={(id) => {
          setNewOpen(false);
          close();
          router.push(`/workspace?p=${id}`);
        }}
      />
    </>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <div className="flex h-dvh overflow-hidden bg-obsidian">
      <Sidebar collapsed={collapsed} onCollapse={() => setCollapsed(true)} />
      <main className="relative min-w-0 flex-1 overflow-y-auto">
        {collapsed && (
          <button type="button" onClick={() => setCollapsed(false)} aria-label="Open sidebar" className="btn-ghost absolute top-3 left-3 z-10 hidden p-2 lg:inline-flex">
            <PanelLeftClose className="size-[18px] rotate-180" strokeWidth={1.75} />
          </button>
        )}
        {children}
      </main>
    </div>
  );
}
