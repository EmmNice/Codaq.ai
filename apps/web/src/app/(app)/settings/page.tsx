"use client";

import { RestrictionNotice } from "@/components/app/restriction-notice";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Bell,
  Gift,
  BrainCircuit,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Database,
  KeyRound,
  Link2,
  Palette,
  ShieldCheck,
  User,
  UserCog,
} from "lucide-react";
import { cn } from "@codaq/ui";
import { account, api } from "@/lib/api";
import { type Connected } from "@/lib/integrations";
import { ProfileSection } from "./_sections/profile";
import { AccountSection } from "./_sections/account";
import { SecuritySection } from "./_sections/security";
import { AppearanceSection } from "./_sections/appearance";
import { AgentSection } from "./_sections/agent";
import { ConnectionsSection } from "./_sections/connections";
import { UsageSection } from "./_sections/usage";
import { DataSection } from "./_sections/data";
import { ApiIntegrationSection } from "./_sections/api-keys";
import { NotificationsSection } from "./_sections/notifications";
import { ReferralsSection } from "./_sections/referrals";
import { SpendingLimitSection } from "./_sections/spending-limit";

type Tab =
  | "profile"
  | "account"
  | "security"
  | "appearance"
  | "agent"
  | "notifications"
  | "api"
  | "connections"
  | "usage"
  | "referrals"
  | "data";

const GROUPS: {
  title: string;
  items: { id: Tab; label: string; icon: typeof User; description: string }[];
}[] = [
  {
    title: "Account",
    items: [
      {
        id: "profile",
        label: "Profile",
        icon: User,
        description: "Your name and how you appear",
      },
      {
        id: "account",
        label: "Account",
        icon: UserCog,
        description: "Email, plan and account ID",
      },
      {
        id: "security",
        label: "Security",
        icon: ShieldCheck,
        description: "Password, two-factor and sessions",
      },
    ],
  },
  {
    title: "Workspace",
    items: [
      {
        id: "appearance",
        label: "Appearance",
        icon: Palette,
        description: "Light, dark or match your device",
      },
      {
        id: "agent",
        label: "AI & agent",
        icon: BrainCircuit,
        description: "How the agent works",
      },
      {
        id: "notifications",
        label: "Notifications",
        icon: Bell,
        description: "Agent alerts and email",
      },
      {
        id: "api",
        label: "API integration",
        icon: KeyRound,
        description: "Use your own OpenAI, Anthropic, Gemini or OpenRouter key",
      },
      {
        id: "connections",
        label: "Connected accounts",
        icon: Link2,
        description: "GitHub, GitLab and hosting",
      },
      {
        id: "usage",
        label: "Usage & billing",
        icon: CreditCard,
        description: "Credits, plan and recent usage",
      },
      {
        id: "referrals",
        label: "Referrals",
        icon: Gift,
        description: "Share your link, earn $10 in building credit",
      },
    ],
  },
  {
    title: "Data",
    items: [
      {
        id: "data",
        label: "Data & privacy",
        icon: Database,
        description: "Export your apps, delete your account",
      },
    ],
  },
];

const TABS = GROUPS.flatMap((g) => g.items);

export default function SettingsPage() {
  const params = useSearchParams();
  const router = useRouter();
  const raw = params.get("tab");
  const tab = TABS.find((t) => t.id === raw)?.id ?? null;
  const current = TABS.find((t) => t.id === (tab ?? "profile"))!;
  // push (not replace): each section is a step in history, so Back returns to the previous one.
  const open = (id: Tab) => router.push(`/settings?tab=${id}`);

  return (
    <div className="mx-auto max-w-6xl px-5 pt-8 pb-16 lg:pt-12">
      <div className={cn(tab && "hidden lg:block")}>
        <h1 className="text-2xl font-bold text-white">Settings</h1>
        <p className="mt-1 text-sm text-slate">
          Manage your account, security and how Codaq works for you.
        </p>
      </div>

      <div className="mt-6">
        <RestrictionNotice />
      </div>
      <div className="mt-8 flex gap-10">
        {/* Desktop: persistent left navigation. Phone: this list is the first screen. */}
        <nav
          aria-label="Settings"
          className={cn(
            "w-full shrink-0 lg:block lg:w-60",
            tab ? "hidden" : "block",
          )}
        >
          {GROUPS.map((g) => (
            <div key={g.title} className="mb-6">
              <p className="mb-2 px-3 text-xs font-semibold tracking-wider text-slate uppercase">
                {g.title}
              </p>
              <ul className="overflow-hidden rounded-2xl border border-line-soft bg-charcoal lg:rounded-none lg:border-0 lg:bg-transparent">
                {g.items.map((t) => {
                  const active = (tab ?? "profile") === t.id;
                  return (
                    <li
                      key={t.id}
                      className="border-b border-line-soft last:border-0 lg:border-0"
                    >
                      <button
                        type="button"
                        onClick={() => open(t.id)}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          "flex w-full items-center gap-3 px-4 py-3.5 text-left transition lg:rounded-lg lg:px-3 lg:py-2",
                          active
                            ? "lg:bg-white/[0.08] lg:text-white"
                            : "text-slate-2 hover:bg-white/[0.04] hover:text-white",
                        )}
                      >
                        <t.icon
                          className={cn(
                            "size-[18px] shrink-0",
                            active ? "lg:text-pink" : "text-slate",
                          )}
                          strokeWidth={1.75}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-[15px] text-white lg:text-sm lg:text-inherit">
                            {t.label}
                          </span>
                          <span className="block truncate text-xs text-slate lg:hidden">
                            {t.description}
                          </span>
                        </span>
                        <ChevronRight className="size-4 text-slate lg:hidden" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div
          className={cn("min-w-0 flex-1", tab ? "block" : "hidden lg:block")}
        >
          <button
            type="button"
            onClick={() => router.push("/settings")}
            className="mb-4 inline-flex items-center gap-1 text-sm text-slate hover:text-white lg:hidden"
          >
            <ChevronLeft className="size-4" /> Settings
          </button>
          <header className="mb-6 border-b border-line-soft pb-5">
            <h2 className="text-xl font-semibold text-white">
              {current.label}
            </h2>
            <p className="mt-1 text-sm text-slate">{current.description}</p>
          </header>
          <div className="space-y-6">
            {current.id === "profile" && <ProfileSection />}
            {current.id === "account" && <AccountSection />}
            {current.id === "security" && <SecuritySection />}
            {current.id === "appearance" && <AppearanceSection />}
            {current.id === "agent" && <AgentSection />}
            {current.id === "notifications" && <NotificationsSection />}
            {current.id === "api" && <ApiIntegrationSection />}
            {current.id === "connections" && <ConnectionsSection />}
            {current.id === "usage" && (
              <>
                <SpendingLimitSection />
                <UsageSection />
              </>
            )}
            {current.id === "referrals" && <ReferralsSection />}
            {current.id === "data" && <DataSection />}
          </div>
        </div>
      </div>
    </div>
  );
}
