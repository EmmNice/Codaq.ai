"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  CreditCard,
  Gift,
  Download,
  FileText,
  MoreHorizontal,
  Users,
  Layers,
  LifeBuoy,
  Library,
  LogOut,
  Monitor,
  Moon,
  Sun,
  Menu,
  PanelLeftClose,
  Pin,
  PinOff,
  Plus,
  Rocket,
  Search,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import { formatUsd, PLANS } from "@codaq/core";
import { cn, LogoMark } from "@codaq/ui";
import { NotificationBell } from "./notification-bell";
import { useSession } from "@/components/app/session";
import { useNavTracker } from "@/lib/nav";
import { useTheme } from "@/lib/theme";
import { timeAgo } from "@/lib/time";
import { NewProjectDialog } from "./new-project";
import { WorkspaceSwitcher } from "./workspace-switcher";

/** Each destination appears exactly once, so only one item is ever highlighted. */
const PRIMARY = [
  { href: "/import", label: "Import", icon: Download },
  { href: "/projects", label: "Library", icon: Library },
  { href: "/integrations", label: "Integrations", icon: Layers },
];

/** Less-used pages, under More (like Replit). The logo goes Home. */
const MORE = [
  { href: "/deployments", label: "Deployments", icon: Rocket },
  { href: "/workspaces", label: "Workspaces", icon: Users },
  { href: "/support", label: "Help & support", icon: LifeBuoy },
  { href: "/docs", label: "Documentation", icon: FileText },
  { href: "/community", label: "Join our community", icon: Users },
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

const isActive = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

function MoreNav({ pathname }: { pathname: string }) {
  const inside = MORE.some((n) => isActive(pathname, n.href));
  const [open, setOpen] = useState(inside);
  // Open the list when you arrive on one of its pages, but let More always close it.
  const [seen, setSeen] = useState(pathname);
  if (seen !== pathname) {
    setSeen(pathname);
    if (inside) setOpen(true);
  }
  return (
    <>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-slate-2 transition hover:bg-white/5 hover:text-white">
        <MoreHorizontal className="size-4" /> More
      </button>
      {open && (
        <div className="space-y-0.5 pl-3">
          {MORE.map((n) => (
            <NavItem key={n.href} {...n} active={isActive(pathname, n.href)} />
          ))}
        </div>
      )}
    </>
  );
}

function NavItem({ href, label, icon: Icon, active }: { href: string; label: string; icon: typeof Library; active: boolean }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-3 rounded-lg px-3 py-2 text-[15px] transition-colors",
        active ? "bg-white/[0.08] font-medium text-white" : "text-slate-2 hover:bg-white/[0.04] hover:text-white",
      )}
    >
      <Icon className={cn("size-[18px]", active ? "text-pink" : "text-slate")} strokeWidth={1.75} />
      {label}
    </Link>
  );
}

function AccountMenu({ onNavigate }: { onNavigate: () => void }) {
  const { me, logout } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const displayName = me.name || me.email.split("@")[0]!;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const item = "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-slate-2 transition hover:bg-white/[0.06] hover:text-white";
  return (
    <div ref={ref} className="relative">
      {open && (
        <div role="menu" className="absolute right-0 bottom-full left-0 mb-2 rounded-xl border border-line bg-charcoal-2 p-1.5 shadow-2xl shadow-black/60">
          <div className="border-b border-line-soft px-3 pt-1.5 pb-2.5">
            <p className="truncate text-sm font-medium text-white">{displayName}</p>
            <p className="truncate text-xs text-slate">{me.email}</p>
          </div>
          <div className="pt-1.5">
            {[
              { href: "/settings", label: "Settings", icon: Settings },
              { href: "/billing", label: "Plans & billing", icon: CreditCard },
              { href: "/settings?tab=referrals", label: "Refer & earn $10", icon: Gift },
              { href: "/support", label: "Help & support", icon: LifeBuoy },
            ].map((m) => (
              <Link key={m.href} role="menuitem" href={m.href} className={item} onClick={() => { setOpen(false); onNavigate(); }}>
                <m.icon className="size-4 text-slate" /> {m.label}
              </Link>
            ))}
            <ThemeRow />
            <button type="button" role="menuitem" className={item} onClick={() => void logout()}>
              <LogOut className="size-4 text-slate" /> Log out
            </button>
          </div>
        </div>
      )}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition hover:bg-white/[0.05]"
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-pink text-sm font-semibold text-white">{displayName.charAt(0).toUpperCase()}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] text-white">{displayName}</span>
          <span className="block truncate text-xs text-slate">{me.username ? `@${me.username} · ` : ""}{PLANS[me.plan]?.name ?? me.plan} plan</span>
        </span>
        <ChevronDown className={cn("size-4 text-slate transition", open ? "" : "rotate-180")} />
      </button>
    </div>
  );
}

function ThemeRow() {
  const [theme, setTheme] = useTheme();
  const opts = [
    { id: "light" as const, icon: Sun, label: "Light" },
    { id: "dark" as const, icon: Moon, label: "Dark" },
    { id: "system" as const, icon: Monitor, label: "System" },
  ];
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2 text-sm text-slate-2">
      Theme
      <div role="radiogroup" aria-label="Theme" className="inline-flex rounded-lg border border-line p-0.5">
        {opts.map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={theme === o.id} aria-label={o.label} title={o.label} onClick={() => setTheme(o.id)} className={cn("rounded-md p-1.5 transition", theme === o.id ? "bg-white/[0.1] text-white" : "text-slate hover:text-white")}>
            <o.icon className="size-3.5" />
          </button>
        ))}
      </div>
    </div>
  );
}

function SidebarContent({ onClose, onCollapse, onNew }: { onClose: () => void; onCollapse: () => void; onNew: () => void }) {
  const { me, projects } = useSession();
  const pathname = usePathname();
  const currentProject = useSearchParams().get("p");
  const [recentOpen, setRecentOpen] = useState(true);
  const [query, setQuery] = useState<string | null>(null);
  const { pinned, toggle } = usePinned();

  const recent = useMemo(() => {
    const list = projects.filter((p) => (query ? p.name.toLowerCase().includes(query.toLowerCase()) : true));
    return [...list.filter((p) => pinned.includes(p.projectId)), ...list.filter((p) => !pinned.includes(p.projectId))].slice(0, 20);
  }, [projects, pinned, query]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-4 pt-4 pb-3">
        <Link href="/home" aria-label="Codaq home">
          <LogoMark className="size-7" glow={false} />
        </Link>
        <div className="flex items-center gap-1">
          <button type="button" className="btn-ghost p-2" aria-label="Search projects" aria-pressed={query !== null} onClick={() => setQuery((q) => (q === null ? "" : null))}>
            <Search className="size-[18px]" strokeWidth={1.75} />
          </button>
          <span className="hidden lg:block">
            <NotificationBell />
          </span>
          <button type="button" className="btn-ghost hidden p-2 lg:inline-flex" aria-label="Collapse sidebar" onClick={onCollapse}>
            <PanelLeftClose className="size-[18px]" strokeWidth={1.75} />
          </button>
          <button type="button" className="btn-ghost p-2 lg:hidden" aria-label="Close menu" onClick={onClose}>
            <X className="size-[18px]" />
          </button>
        </div>
      </div>

      <div className="space-y-2 px-3">
        <WorkspaceSwitcher />
        <button
          type="button"
          onClick={onNew}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-white py-2 text-[15px] font-medium text-obsidian transition hover:bg-white/90"
        >
          <Plus className="size-[18px]" strokeWidth={2} /> New project
        </button>
        {query !== null && (
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search projects"
            aria-label="Search projects"
            className="w-full rounded-lg border border-line bg-obsidian px-3 py-2 text-base text-white outline-none focus:border-pink/60 sm:text-sm"
          />
        )}
      </div>

      {/* One scroll area for navigation and recent projects, so the list is never squeezed. */}
      <div className="mt-3 min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
        <nav className="space-y-0.5" aria-label="Main">
          {PRIMARY.map((n) => (
            <NavItem key={n.href} {...n} active={isActive(pathname, n.href)} />
          ))}
          <MoreNav pathname={pathname} />
        </nav>

        <div className="mt-5">
          <button
            type="button"
            onClick={() => setRecentOpen((v) => !v)}
            aria-expanded={recentOpen}
            className="flex w-full items-center justify-between rounded-md px-3 py-1.5 text-xs font-semibold tracking-wider text-slate uppercase hover:text-slate-2"
          >
            Recent projects <ChevronDown className={cn("size-4 transition", !recentOpen && "-rotate-90")} />
          </button>
          {recentOpen && (
            <ul className="mt-1 space-y-0.5">
              {recent.length === 0 && (
                <li className="px-3 py-2 text-sm text-slate">{query ? "No matching projects" : "No projects yet"}</li>
              )}
              {recent.map((p) => {
                const isPinned = pinned.includes(p.projectId);
                const active = pathname === "/workspace" && currentProject === p.projectId;
                return (
                  <li key={p.projectId} className={cn("group flex items-center rounded-lg transition-colors", active ? "bg-white/[0.08]" : "hover:bg-white/[0.04]")}>
                    <Link href={`/workspace?p=${p.projectId}`} aria-current={active ? "page" : undefined} className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2">
                      <span
                        className={cn(
                          "flex size-8 shrink-0 items-center justify-center rounded-lg border text-sm font-semibold",
                          active ? "border-pink/50 bg-pink/15 text-pink" : "border-line bg-white/[0.04] text-slate-2",
                        )}
                        aria-hidden
                      >
                        {p.name.charAt(0).toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={cn("block truncate text-[15px]", active ? "font-medium text-white" : "text-slate-2 group-hover:text-white")}>{p.name}</span>
                        <span className="block truncate text-xs text-slate">
                          {p.publishedUrl ? "Live · " : ""}
                          {timeAgo(p.updatedAt)}
                        </span>
                      </span>
                    </Link>
                    <button
                      type="button"
                      onClick={() => toggle(p.projectId)}
                      aria-label={isPinned ? `Unpin ${p.name}` : `Pin ${p.name}`}
                      className={cn(
                        "mr-1 rounded p-2 text-slate transition hover:text-white",
                        // Touch screens have no hover: keep the pin reachable there.
                        isPinned ? "opacity-100" : "opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:focus-visible:opacity-100",
                      )}
                    >
                      {isPinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
                    </button>
                  </li>
                );
              })}
              {projects.length > recent.length && !query && (
                <li>
                  <Link href="/projects" className="block px-3 py-2 text-sm text-slate hover:text-white">
                    View all {projects.length} projects →
                  </Link>
                </li>
              )}
            </ul>
          )}
        </div>

      </div>

      <div className="space-y-2 border-t border-line-soft p-3">
        <Link href="/billing" className="flex items-center gap-3 rounded-xl border border-line bg-white/[0.03] px-3 py-2.5 transition hover:border-slate/50">
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-white">{me.plan === "FREE" ? "Upgrade your plan" : "Manage your plan"}</span>
            <span className="block text-xs text-slate">{me.plan === "FREE" ? "Unlock more credits" : `${formatUsd(me.balanceMicro)} credit left`}</span>
          </span>
          <span className="flex size-8 items-center justify-center rounded-lg bg-pink text-white">
            <Sparkles className="size-4" />
          </span>
        </Link>
        <AccountMenu onNavigate={onClose} />
      </div>
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  useNavTracker();
  useTheme(); // keeps "system" in sync with the device

  // Close the phone menu once the NEW page is on screen, not on tap; closing on tap briefly
  // revealed the old page underneath (the "flash" of another section).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMobileOpen(false);
  }, [pathname, search]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMobileOpen(false);
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [mobileOpen]);

  // The editor is full-screen and has its own header.
  if (pathname === "/workspace" || pathname === "/onboarding") return <>{children}</>;

  const content = <SidebarContent onClose={() => setMobileOpen(false)} onCollapse={() => setCollapsed(true)} onNew={() => setNewOpen(true)} />;
  return (
    <div className="flex h-dvh overflow-hidden bg-obsidian">
      {!collapsed && <aside className="hidden w-72 shrink-0 border-r border-line-soft bg-charcoal lg:block">{content}</aside>}
      <div className={cn("fixed inset-0 z-50 lg:hidden", mobileOpen ? "" : "pointer-events-none")} aria-hidden={!mobileOpen}>
        <div className={cn("absolute inset-0 bg-black/60 transition-opacity duration-200", mobileOpen ? "opacity-100" : "opacity-0")} onClick={() => setMobileOpen(false)} />
        <aside
          className={cn(
            "absolute inset-y-0 left-0 w-[86%] max-w-80 border-r border-line-soft bg-charcoal shadow-2xl transition-transform duration-200 ease-out",
            mobileOpen ? "translate-x-0" : "-translate-x-full",
          )}
          inert={!mobileOpen}
        >
          {content}
        </aside>
      </div>
      <main className="relative min-w-0 flex-1 overflow-y-auto">
        <div className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-line-soft bg-obsidian/90 px-3 backdrop-blur lg:hidden">
          <button className="btn-ghost p-2" onClick={() => setMobileOpen(true)} aria-label="Open menu" aria-expanded={mobileOpen}>
            <Menu className="size-5" />
          </button>
          <Link href="/home" aria-label="Codaq home">
            <LogoMark className="size-6" glow={false} />
          </Link>
          <span className="ml-auto">
            <NotificationBell align="right" />
          </span>
          <button type="button" onClick={() => setNewOpen(true)} className="btn-ghost p-2" aria-label="New project">
            <Plus className="size-5" />
          </button>
        </div>
        {collapsed && (
          <button type="button" onClick={() => setCollapsed(false)} aria-label="Open sidebar" className="btn-ghost absolute top-3 left-3 z-10 hidden p-2 lg:inline-flex">
            <PanelLeftClose className="size-[18px] rotate-180" strokeWidth={1.75} />
          </button>
        )}
        {children}
      </main>
      <NewProjectDialog
        open={newOpen}
        onClose={() => setNewOpen(false)}
        onCreated={(id) => {
          setNewOpen(false);
          router.push(`/workspace?p=${id}`);
        }}
        onImport={() => {
          setNewOpen(false);
          router.push("/import");
        }}
      />
    </div>
  );
}

/** App chrome (sidebar + mobile header). Mounted once in the (app) layout so it never remounts between pages. */
export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <Suspense>
      <Shell>{children}</Shell>
    </Suspense>
  );
}
