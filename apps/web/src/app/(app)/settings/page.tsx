"use client";

import { confirmDialog } from "@/components/app/confirm";
import Link from "next/link";
import { RestrictionNotice } from "@/components/app/restriction-notice";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  Bell,
  Gift,
  BrainCircuit,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  CreditCard,
  Database,
  Download,
  RefreshCw,
  Search,
  ExternalLink,
  KeyRound,
  Link2,
  Loader2,
  LogOut,
  Monitor,
  Moon,
  Palette,
  Sun,
  ShieldCheck,
  User,
  UserCog,
} from "lucide-react";
import { EMAIL_TOPIC_IDS, EMAIL_TOPICS, formatUsd, notificationPrefs, PLANS } from "@codaq/core";
import {
  Alert,
  cn,
  Input,
  PasswordInput,
  Select,
  Spinner,
  Switch,
} from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { GitHostIcon } from "@/components/app/git-icons";
import { useAutonomy, useAutoPreview, useModelChoice, usePlanDefault, useSendBehavior } from "@/lib/agent-prefs";
import { notificationsApi, useAgentSound, useDesktopNotify } from "@/lib/notify-prefs";
import { byokApi, byokChanged, type ByokKey, type ByokModel, type ByokProviderInfo } from "@/lib/byok";
import { account, api, onboardingApi, type Project } from "@/lib/api";
import {
  changePassword,
  disableTotp,
  signOut,
  startTotpSetup,
  totpEnabled,
} from "@/lib/auth";
import {
  GIT_INFO,
  integrationsApi,
  PROVIDER_INFO,
  type Connected,
} from "@/lib/integrations";
import { timeAgo } from "@/lib/time";
import { useTheme, type ThemeChoice } from "@/lib/theme";
import type { ModelChoice } from "@/components/prompt/model-picker";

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

function Panel({
  title,
  description,
  children,
  footer,
  danger,
}: {
  title: string;
  description?: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  danger?: boolean;
}) {
  return (
    <section
      className={cn(
        "overflow-hidden rounded-2xl border bg-charcoal",
        danger ? "border-danger/40" : "border-line",
      )}
    >
      <div className="p-5 sm:p-6">
        <h3
          className={cn(
            "font-semibold",
            danger ? "text-[#ffb3c1]" : "text-white",
          )}
        >
          {title}
        </h3>
        {description && (
          <p className="mt-1 text-sm text-slate">{description}</p>
        )}
        {children && <div className="mt-5">{children}</div>}
      </div>
      {footer && (
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line-soft bg-white/[0.02] px-5 py-3 sm:px-6">
          {footer}
        </div>
      )}
    </section>
  );
}

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 border-b border-line-soft py-3 last:border-0 sm:flex-row sm:items-center sm:gap-6">
      <dt className="w-40 shrink-0 text-sm text-slate">{label}</dt>
      <dd className="min-w-0 flex-1 text-sm break-words text-white">
        {children}
      </dd>
    </div>
  );
}

const USERNAME = /^[a-z0-9][a-z0-9_-]{1,28}[a-z0-9]$/;

function ProfileSection() {
  const { me, refresh } = useSession();
  // Accounts from before onboarding asked for first and last names only have a display name.
  const [first, setFirst] = useState(me.firstName ?? (me.name ?? "").split(" ")[0] ?? "");
  const [last, setLast] = useState(me.lastName ?? (me.firstName ? "" : (me.name ?? "").split(" ").slice(1).join(" ")));
  const [username, setUsername] = useState(me.username ?? "");
  const [usernameState, setUsernameState] = useState<"idle" | "checking" | "available" | "taken" | "invalid">("idle");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const display = me.name || me.email.split("@")[0]!;
  const handle = username.trim().toLowerCase();
  const usernameChanged = handle !== (me.username ?? "");
  const dirty =
    first.trim().length > 0 &&
    (first.trim() !== (me.firstName ?? "") || last.trim() !== (me.lastName ?? "") || (usernameChanged && handle.length > 0));
  const usernameOk = !usernameChanged || handle.length === 0 || usernameState === "available";

  useEffect(() => {
    if (!usernameChanged || !handle) {
      // Reset when the field matches the saved username again.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setUsernameState("idle");
      return;
    }
    if (!USERNAME.test(handle)) {
      setUsernameState("invalid");
      return;
    }
    setUsernameState("checking");
    const t = setTimeout(() => {
      onboardingApi
        .usernameAvailable(handle)
        .then((r) => setUsernameState(r.available ? "available" : "taken"))
        .catch(() => setUsernameState("idle"));
    }, 350);
    return () => clearTimeout(t);
  }, [handle, usernameChanged]);

  return (
    <>
      <Panel title="Your profile" description="This is how you appear in Codaq, in emails we send you and in support conversations.">
        <div className="flex items-center gap-4">
          <span className="flex size-16 items-center justify-center rounded-full bg-pink text-2xl font-semibold text-white">{display.charAt(0).toUpperCase()}</span>
          <div className="min-w-0">
            <p className="truncate text-lg font-medium text-white">{display}</p>
            {me.username && <p className="truncate text-sm text-slate-2">@{me.username}</p>}
            <p className="truncate text-sm text-slate">{me.email}</p>
          </div>
        </div>
        {me.customerId && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line-soft bg-obsidian/60 px-4 py-3">
            <div>
              <p className="text-xs text-slate">Customer ID</p>
              <p className="font-mono text-sm text-white">{me.customerId}</p>
            </div>
            <button type="button" className="btn-outline px-3 py-1.5 text-xs" onClick={() => void navigator.clipboard?.writeText(me.customerId!)}>
              Copy
            </button>
            <p className="w-full text-xs text-slate">Quote this when you contact support. It never changes.</p>
          </div>
        )}
      </Panel>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!dirty || !usernameOk) return;
          setBusy(true);
          setMsg(null);
          try {
            await account.updateProfile({ firstName: first.trim(), lastName: last.trim(), ...(usernameChanged && handle ? { username: handle } : {}) });
            await refresh();
            setMsg({ kind: "success", text: "Saved." });
          } catch (err) {
            setMsg({ kind: "error", text: (err as Error).message });
          } finally {
            setBusy(false);
          }
        }}
      >
        <Panel
          title="Name and username"
          description="Your name is shown on your account and to people you invite. Your username is your unique handle on Codaq."
          footer={
            <button type="submit" disabled={!dirty || !usernameOk || busy} className="btn-primary px-4 py-2">
              {busy && <Loader2 className="size-4 animate-spin" />} Save
            </button>
          }
        >
          <div className="max-w-md space-y-3">
            {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Input label="First name" autoComplete="given-name" maxLength={40} value={first} onChange={(e) => setFirst(e.target.value)} />
              <Input label="Last name" autoComplete="family-name" maxLength={40} value={last} onChange={(e) => setLast(e.target.value)} />
            </div>
            <div>
              <Input label="Username" autoComplete="username" autoCapitalize="off" spellCheck={false} maxLength={30} value={username} placeholder="yourname" onChange={(e) => setUsername(e.target.value.replace(/\s/g, ""))} />
              <p className={cn("mt-1.5 text-xs", usernameState === "taken" || usernameState === "invalid" ? "text-[#ffb3c1]" : usernameState === "available" ? "text-success" : "text-slate")}>
                {usernameState === "checking"
                  ? "Checking…"
                  : usernameState === "available"
                    ? `@${handle} is available.`
                    : usernameState === "taken"
                      ? `@${handle} is taken.`
                      : usernameState === "invalid"
                        ? "Use 3-30 letters, numbers, - or _. Start and end with a letter or number."
                        : me.username
                          ? `You appear as @${me.username}.`
                          : "Pick a unique handle, like @yourname."}
              </p>
            </div>
          </div>
        </Panel>
      </form>
    </>
  );
}

function CopyButton({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label="Copy"
      onClick={async () => {
        await navigator.clipboard.writeText(value).catch(() => undefined);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      className="ml-2 inline-flex rounded p-1 text-slate hover:text-white"
    >
      {done ? (
        <Check className="size-3.5 text-success" />
      ) : (
        <Copy className="size-3.5" />
      )}
    </button>
  );
}

function AccountSection() {
  const { me, logout } = useSession();
  const planName = PLANS[me.plan]?.name ?? me.plan;
  return (
    <>
      <Panel title="Account details">
        <dl>
          <Row label="Email">
            {me.email}
            <p className="mt-0.5 text-xs text-slate">
              Your email is your sign-in. Each email can have only one Codaq
              account, so it can&apos;t be changed.
            </p>
          </Row>
          <Row label="Plan">
            {planName}{" "}
            <Link
              href="/billing"
              className="ml-2 text-xs text-pink hover:underline"
            >
              {me.plan === "FREE" ? "Upgrade" : "Manage"}
            </Link>
          </Row>
          {me.createdAt && (
            <Row label="Member since">
              {new Date(me.createdAt).toLocaleDateString(undefined, {
                year: "numeric",
                month: "long",
                day: "numeric",
              })}
            </Row>
          )}
          <Row label="Status">
            {me.status === "ACTIVE" ? "Active" : me.status.toLowerCase()}
          </Row>
          <Row label="Account ID">
            <span className="font-mono text-xs text-slate-2">{me.sub}</span>
            <CopyButton value={me.sub} />
          </Row>
        </dl>
      </Panel>
      <Panel
        title="Sign out"
        description="Sign out of Codaq in this browser."
        footer={
          <button
            type="button"
            className="btn-outline px-4 py-2"
            onClick={() => void logout()}
          >
            <LogOut className="size-4" /> Log out
          </button>
        }
      />
    </>
  );
}

function SecuritySection() {
  return (
    <>
      <PasswordPanel />
      <TwoFactorPanel />
      <SessionsPanel />
    </>
  );
}

function PasswordPanel() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{
    kind: "error" | "success";
    text: string;
  } | null>(null);
  const strongEnough =
    next.length >= 10 &&
    /[a-z]/.test(next) &&
    /[A-Z]/.test(next) &&
    /\d/.test(next);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (next !== confirm)
          return setMsg({
            kind: "error",
            text: "The new passwords don't match.",
          });
        if (!strongEnough)
          return setMsg({
            kind: "error",
            text: "Use at least 10 characters with upper and lower case letters and a number.",
          });
        setBusy(true);
        setMsg(null);
        try {
          await changePassword(current, next);
          setCurrent("");
          setNext("");
          setConfirm("");
          setMsg({ kind: "success", text: "Password changed." });
        } catch (err) {
          setMsg({ kind: "error", text: (err as Error).message });
        } finally {
          setBusy(false);
        }
      }}
    >
      <Panel
        title="Password"
        description="Use a password you don't use anywhere else."
        footer={
          <button
            type="submit"
            disabled={busy || !current || !next || !confirm}
            className="btn-primary px-4 py-2"
          >
            {busy && <Loader2 className="size-4 animate-spin" />} Change
            password
          </button>
        }
      >
        <div className="max-w-md space-y-4">
          {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
          <PasswordInput
            label="Current password"
            autoComplete="current-password"
            required
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
          <PasswordInput
            label="New password"
            autoComplete="new-password"
            required
            minLength={10}
            value={next}
            onChange={(e) => setNext(e.target.value)}
            hint="At least 10 characters with upper and lower case letters and a number."
          />
          <PasswordInput
            label="Confirm new password"
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </div>
      </Panel>
    </form>
  );
}

function TwoFactorPanel() {
  const { me } = useSession();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<{
    secret: string;
    associate: (c: string) => Promise<void>;
  } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{
    kind: "error" | "success";
    text: string;
  } | null>(null);
  const otpUri = setup
    ? `otpauth://totp/Codaq:${encodeURIComponent(me.email)}?secret=${setup.secret}&issuer=Codaq`
    : "";

  useEffect(() => {
    totpEnabled()
      .then(setEnabled)
      .catch(() => setEnabled(false));
  }, []);

  const badge =
    enabled === null ? null : enabled ? (
      <span className="rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-medium text-success">
        On
      </span>
    ) : (
      <span className="rounded-full bg-white/[0.06] px-2.5 py-0.5 text-xs font-medium text-slate-2">
        Off
      </span>
    );

  return (
    <Panel
      title="Two-factor authentication"
      description={
        <>
          Ask for a code from an authenticator app (Google Authenticator,
          1Password, Authy) every time you log in. {badge}
        </>
      }
    >
      <div className="space-y-4">
        {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
        {enabled === null ? (
          <Spinner />
        ) : enabled ? (
          <button
            type="button"
            className="btn-outline px-4 py-2"
            disabled={busy}
            onClick={async () => {
              if (!(await confirmDialog({ title: "Turn off two-factor authentication?", body: "Your account will be protected by your password only.", confirmLabel: "Turn off", danger: true }))) return;
              setBusy(true);
              setMsg(null);
              try {
                await disableTotp();
                setEnabled(false);
                setMsg({
                  kind: "success",
                  text: "Two-factor authentication is off.",
                });
              } catch (e) {
                setMsg({ kind: "error", text: (e as Error).message });
              } finally {
                setBusy(false);
              }
            }}
          >
            Turn off
          </button>
        ) : !setup ? (
          <button
            type="button"
            className="btn-outline px-4 py-2"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setMsg(null);
              try {
                setSetup(await startTotpSetup());
              } catch (e) {
                setMsg({ kind: "error", text: (e as Error).message });
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <KeyRound className="size-4" />
            )}{" "}
            Set up authenticator app
          </button>
        ) : (
          <form
            className="max-w-md space-y-4"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setMsg(null);
              try {
                await setup.associate(code);
                setSetup(null);
                setCode("");
                setEnabled(true);
                setMsg({
                  kind: "success",
                  text: "Two-factor authentication is on. You'll be asked for a code when you log in.",
                });
              } catch (err) {
                setMsg({ kind: "error", text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
          >
            <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-2">
              <li>Open your authenticator app and add an account.</li>
              <li>Enter this setup key (or tap the link on this device).</li>
              <li>Type the 6-digit code it shows.</li>
            </ol>
            <div className="rounded-xl border border-line-soft bg-obsidian p-4 text-sm">
              <p className="font-mono text-sm break-all text-white select-all">
                {setup.secret}
              </p>
              <div className="mt-2 flex items-center gap-3">
                <CopyButton value={setup.secret} />
                <a href={otpUri} className="text-xs text-pink underline">
                  Open in authenticator app
                </a>
              </div>
            </div>
            <Input
              label="6-digit code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              className="font-mono tracking-[0.4em]"
            />
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={busy || code.length !== 6}
                className="btn-primary px-4 py-2"
              >
                {busy && <Loader2 className="size-4 animate-spin" />} Turn on
              </button>
              <button
                type="button"
                className="btn-ghost px-4 py-2"
                onClick={() => setSetup(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </Panel>
  );
}

function SessionsPanel() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Panel
      title="Sessions"
      description="Signed in on a device you no longer use? Sign out everywhere, including this browser. You'll need to log in again."
      footer={
        <button
          type="button"
          className="btn-outline px-4 py-2"
          disabled={busy}
          onClick={async () => {
            if (!(await confirmDialog({ title: "Sign out everywhere?", body: "You'll be signed out of Codaq on every device, including this one.", confirmLabel: "Sign out" }))) return;
            setBusy(true);
            await signOut(); // global sign-out revokes every refresh token
            router.replace("/login");
          }}
        >
          {busy && <Loader2 className="size-4 animate-spin" />} Sign out of all
          devices
        </button>
      }
    />
  );
}

function AppearanceSection() {
  const [theme, setTheme] = useTheme();
  const choices: {
    id: ThemeChoice;
    label: string;
    icon: typeof Sun;
    hint: string;
  }[] = [
    { id: "light", label: "Light", icon: Sun, hint: "Bright background" },
    { id: "dark", label: "Dark", icon: Moon, hint: "Easy on the eyes" },
    { id: "system", label: "System", icon: Monitor, hint: "Match your device" },
  ];
  return (
    <Panel title="Theme" description="Applies on this device.">
      <div
        role="radiogroup"
        aria-label="Theme"
        className="grid gap-3 sm:grid-cols-3"
      >
        {choices.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={theme === c.id}
            onClick={() => setTheme(c.id)}
            className={cn(
              "rounded-xl border p-4 text-left transition",
              theme === c.id
                ? "border-pink bg-pink/[0.06]"
                : "border-line hover:border-slate/50",
            )}
          >
            <c.icon
              className={cn(
                "size-5",
                theme === c.id ? "text-pink" : "text-slate",
              )}
            />
            <p className="mt-2 text-sm font-medium text-white">{c.label}</p>
            <p className="text-xs text-slate">{c.hint}</p>
          </button>
        ))}
      </div>
    </Panel>
  );
}

/** Everyone: what a message sent mid-task does, and whether Preview opens by itself. */
function WorkingPrefs() {
  const [send, setSend] = useSendBehavior();
  const [autoPreview, setAutoPreview] = useAutoPreview();
  const opts = [
    { id: "steer" as const, title: "Steer", body: "Codaq takes it into account in the task it's working on." },
    { id: "queue" as const, title: "Queue", body: "It waits and runs as the next task when this one finishes." },
  ];
  return (
    <>
      <Panel title="Messages while Codaq works" description="What happens when you send a message before the current task is done.">
        <div role="radiogroup" aria-label="Messages while Codaq works" className="grid gap-2 sm:grid-cols-2">
          {opts.map((o) => (
            <button key={o.id} type="button" role="radio" aria-checked={send === o.id} onClick={() => setSend(o.id)} className={cn("rounded-xl border p-4 text-left transition", send === o.id ? "border-pink/60 bg-pink/10" : "border-line-soft bg-obsidian/60 hover:border-slate/50")}>
              <span className="block text-sm font-medium text-white">{o.title}</span>
              <span className="mt-1 block text-xs text-slate">{o.body}</span>
            </button>
          ))}
        </div>
      </Panel>
      <Panel title="Preview" description="Show the app as soon as Codaq starts building.">
        <div className="flex items-center justify-between gap-4 rounded-xl border border-line-soft bg-obsidian/60 px-4 py-3">
          <p className="text-sm font-medium text-white">Open Preview automatically</p>
          <Switch label="Open Preview automatically" checked={autoPreview} onChange={setAutoPreview} />
        </div>
      </Panel>
    </>
  );
}

function AgentSection() {
  return (
    <>
      <AgentModes />
      <WorkingPrefs />
    </>
  );
}

function AgentModes() {
  const { me } = useSession();
  const [autonomy, setAutonomy] = useAutonomy();
  const [planDefault, setPlanDefault] = usePlanDefault();
  const paid = me.plan !== "FREE";
  // The AI mode is chosen in the prompt box, per message; Settings holds how the agent works.
  if (me.limits.agent === false || !paid)
    return (
      <Panel title="How Codaq works" description="Ask first or Autonomous, and Plan mode, are included in the paid plans.">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line-soft bg-obsidian/60 px-4 py-3">
          <p className="text-sm text-slate-2">{me.limits.agent === false ? "Your plan includes AI chat only." : "On Free, Codaq asks before sensitive steps and builds straight away."}</p>
          <a href="/billing" className="btn-primary px-3 py-1.5 text-xs">
            Upgrade
          </a>
        </div>
      </Panel>
    );
  const options = [
    { id: "ask" as const, title: "Ask first", body: "Codaq stops and asks before sensitive steps: deleting files, adding packages, running risky commands." },
    { id: "auto" as const, title: "Autonomous", body: "Codaq works through the whole task without stopping. You can still message it while it works." },
  ];
  return (
    <>
      <Panel title="How Codaq works" description="Applies to every project on this device.">
        <div role="radiogroup" aria-label="How Codaq works" className="grid gap-2 sm:grid-cols-2">
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={autonomy === o.id}
              onClick={() => setAutonomy(o.id)}
              className={cn("rounded-xl border p-4 text-left transition", autonomy === o.id ? "border-pink/60 bg-pink/10" : "border-line-soft bg-obsidian/60 hover:border-slate/50")}
            >
              <span className="block text-sm font-medium text-white">{o.title}</span>
              <span className="mt-1 block text-xs text-slate">{o.body}</span>
            </button>
          ))}
        </div>
      </Panel>
      <Panel title="Plan mode" description="Codaq writes a plan for you to review before it builds. Tap Build this plan to go ahead, or turn Plan off in the chat box for one message.">
        <div className="flex items-center justify-between gap-4 rounded-xl border border-line-soft bg-obsidian/60 px-4 py-3">
          <p className="text-sm font-medium text-white">{planDefault ? "On by default" : "Off by default"}</p>
          <Switch label="Plan mode by default" checked={planDefault} onChange={setPlanDefault} />
        </div>
      </Panel>
    </>
  );
}

function ConnectionsSection() {
  const [connected, setConnected] = useState<Connected[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    integrationsApi
      .list()
      .then((r) => setConnected(r.connected))
      .catch((e) => setError((e as Error).message));
  }, []);
  const rows = [
    ...(["github", "gitlab"] as const).map((id) => ({
      id,
      label: GIT_INFO[id].label,
      kind: "Git — import repositories",
      icon: <GitHostIcon host={id} className="size-4" />,
    })),
    ...(["vercel", "netlify", "railway"] as const).map((id) => ({
      id,
      label: PROVIDER_INFO[id].label,
      kind: "Hosting — deploy projects",
      icon: <ExternalLink className="size-4" />,
    })),
  ];
  return (
    <Panel
      title="Connected accounts"
      description="Accounts Codaq can use on your behalf. Tokens are stored encrypted and never shown again."
      footer={
        <Link href="/integrations" className="btn-outline px-4 py-2">
          Manage connections
        </Link>
      }
    >
      {error ? (
        <Alert>{error}</Alert>
      ) : !connected ? (
        <Spinner />
      ) : (
        <ul className="divide-y divide-line-soft rounded-xl border border-line-soft">
          {rows.map((r) => {
            const c = connected.find((x) => x.provider === r.id);
            return (
              <li key={r.id} className="flex items-center gap-3 px-4 py-3">
                <span className="text-slate-2">{r.icon}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-white">{r.label}</p>
                  <p className="truncate text-xs text-slate">
                    {c
                      ? `${c.account} · connected ${timeAgo(c.connectedAt)}`
                      : r.kind}
                  </p>
                </div>
                <span
                  className={cn(
                    "rounded-full px-2.5 py-0.5 text-xs font-medium",
                    c
                      ? "bg-success/15 text-success"
                      : "bg-white/[0.06] text-slate",
                  )}
                >
                  {c ? "Connected" : "Not connected"}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

interface LedgerEntry {
  kind: string;
  amountUsd: number;
  modelId?: string;
  createdAt: string;
}

function UsageSection() {
  const { me } = useSession();
  const [ledger, setLedger] = useState<LedgerEntry[] | null>(null);
  const [spent30, setSpent30] = useState(0);
  useEffect(() => {
    api<{ entries: LedgerEntry[] }>("/me/ledger")
      .then((r) => {
        const since = Date.now() - 30 * 86400_000;
        setLedger(r.entries);
        setSpent30(
          r.entries
            .filter((e) => e.amountUsd < 0 && Date.parse(e.createdAt) >= since)
            .reduce((n, e) => n - e.amountUsd, 0),
        );
      })
      .catch(() => setLedger([]));
  }, []);
  const pct =
    me.periodCreditsMicro > 0
      ? Math.min(
          100,
          Math.round((me.balanceMicro / me.periodCreditsMicro) * 100),
        )
      : 0;
  return (
    <>
      <Panel
        title="Credits"
        footer={
          <Link href="/billing" className="btn-primary px-4 py-2">
            {me.plan === "FREE" ? "Upgrade plan" : "Plans & billing"}
          </Link>
        }
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-xl border border-line-soft bg-obsidian/60 p-4">
            <p className="text-xs text-slate">Remaining</p>
            <p className="mt-1 font-mono text-xl text-white">
              {formatUsd(me.balanceMicro)}
            </p>
          </div>
          <div className="rounded-xl border border-line-soft bg-obsidian/60 p-4">
            <p className="text-xs text-slate">Used (last 30 days)</p>
            <p className="mt-1 font-mono text-xl text-white">
              ${spent30.toFixed(2)}
            </p>
          </div>
          <div className="rounded-xl border border-line-soft bg-obsidian/60 p-4">
            <p className="text-xs text-slate">Plan</p>
            <p className="mt-1 text-xl text-white">
              {PLANS[me.plan]?.name ?? me.plan}
            </p>
          </div>
        </div>
        {me.periodCreditsMicro > 0 && (
          <div className="mt-4">
            <div className="h-2 overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full bg-pink"
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="mt-1.5 text-xs text-slate">
              {pct}% of {formatUsd(me.periodCreditsMicro)} left
              {me.currentPeriodEnd
                ? ` · renews ${new Date(me.currentPeriodEnd).toLocaleDateString()}`
                : ""}
            </p>
          </div>
        )}
      </Panel>
      <Panel title="Recent activity">
        {ledger === null ? (
          <Spinner />
        ) : ledger.length === 0 ? (
          <p className="text-sm text-slate">No activity yet.</p>
        ) : (
          <ul className="divide-y divide-line-soft">
            {ledger.slice(0, 10).map((e, i) => (
              <li
                key={i}
                className="flex items-center justify-between gap-3 py-2.5 text-sm"
              >
                <span className="min-w-0">
                  <span className="block truncate text-slate-2 capitalize">
                    {e.kind.replace(/_/g, " ").toLowerCase()}
                  </span>
                  <span className="block text-xs text-slate">
                    {timeAgo(e.createdAt)}
                    {e.modelId ? ` · ${e.modelId}` : ""}
                  </span>
                </span>
                <span
                  className={cn(
                    "shrink-0 font-mono",
                    e.amountUsd < 0 ? "text-slate-2" : "text-success",
                  )}
                >
                  {e.amountUsd < 0 ? "−" : "+"}$
                  {Math.abs(e.amountUsd).toFixed(4)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}

function DataSection() {
  return (
    <>
      <ExportAppsPanel />
      <DeleteAccountPanel />
    </>
  );
}

/**
 * Bulk export: Codaq prepares one folder with all your apps on its servers, then emails a link and
 * adds it to your notifications. The link works for 7 days.
 */
function ExportAppsPanel() {
  const { projects } = useSession();
  const params = useSearchParams();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const exportId = params.get("export");

  // Opened from the email or a notification: fetch a fresh download link and start the download.
  useEffect(() => {
    if (!exportId) return;
    let alive = true;
    notificationsApi
      .exportStatus(exportId)
      .then((r) => {
        if (!alive) return;
        if (r.status === "ready" && r.url) {
          setNotice(`Downloading ${r.count ?? ""} app${r.count === 1 ? "" : "s"}. The link works until ${new Date(r.expiresAt).toLocaleDateString()}.`);
          location.assign(r.url);
        } else if (r.status === "pending") setNotice("Your export is still being prepared. You'll get a notification (and an email) when it's ready.");
        else setError("That export didn't finish. Start a new one.");
      })
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [exportId]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await notificationsApi.startExport();
      setOpen(false);
      setNotice("We're preparing your apps. You'll get an email and a notification with the download link, usually within a few minutes.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      title="Export apps"
      description="Bulk export your personal apps. We'll send you a download link when it's ready."
      footer={
        <button type="button" disabled={projects.length === 0} onClick={() => setOpen(true)} className="btn-outline px-4 py-2">
          <Download className="size-4" /> Start export
        </button>
      }
    >
      {notice && <Alert kind="success">{notice}</Alert>}
      {error && <Alert>{error}</Alert>}
      {open && (
        <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label="Export apps">
          <button type="button" aria-label="Close" className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => !busy && setOpen(false)} />
          <div className="relative w-full max-w-md rounded-t-2xl border border-line bg-charcoal p-6 sm:rounded-2xl">
            <h2 className="text-xl font-semibold text-white">Export apps</h2>
            <p className="mt-3 text-sm text-slate-2">We&apos;ll prepare a folder with your apps and send it to your email address and your notifications.</p>
            <p className="mt-2 text-sm text-slate-2">Your export link will be available for 7 days.</p>
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" className="btn-ghost px-4 py-2" disabled={busy} onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="button" className="btn-primary px-4 py-2" disabled={busy} onClick={() => void start()}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />} Start export
              </button>
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}

/**
 * Bring your own key. Keys are checked with the provider, then stored encrypted; the browser only
 * ever sees a masked hint. Paid plans only (the server enforces it).
 */
function ApiIntegrationSection() {
  const { me } = useSession();
  const [model, setModel] = useModelChoice();
  const [data, setData] = useState<{ keys: ByokKey[]; providers: ByokProviderInfo[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const paid = me.plan !== "FREE";
  const load = async () => {
    try {
      setData(await byokApi.list());
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    if (!paid) return;
    let alive = true;
    byokApi
      .list()
      .then((r) => alive && setData(r))
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [paid]);
  const changed = async (provider: string, stillUsable: boolean) => {
    // Turning off or removing the key you're using switches you back to Codaq's models.
    if (!stillUsable && model === `byok:${provider}`) setModel("auto");
    byokChanged();
    await load();
  };

  if (!paid) {
    return (
      <Panel title="API integration" description="Use your own OpenAI, Anthropic, Google Gemini or OpenRouter key with Codaq's agent.">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line-soft bg-obsidian/60 px-4 py-3">
          <p className="text-sm text-slate-2">Using your own API keys is available on paid plans.</p>
          <a href="/billing" className="btn-primary px-3 py-1.5 text-xs">
            Upgrade
          </a>
        </div>
      </Panel>
    );
  }
  return (
    <>
      <Panel
        title="API integration"
        description="Add your own key and choose it in the prompt box. Codaq then runs the agent and chat on your key and uses no Codaq AI credit for those requests; your provider bills you. Choose Auto or a Codaq mode to go back to Codaq's models."
      >
        {error && <Alert>{error}</Alert>}
        {!data ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : (
          <div className="space-y-3">
            {data.providers.map((p) => (
              <ByokCard key={p.id} info={p} saved={data.keys.find((k) => k.provider === p.id)} inUse={model === `byok:${p.id}`} onChanged={(usable) => changed(p.id, usable)} />
            ))}
          </div>
        )}
        <p className="mt-4 text-xs text-slate">
          Keys are checked with the provider before they&apos;re saved, then encrypted (AES-256 with a key held in a separate key service). Codaq never shows a key again and never sends it to your browser. Workspace time (when the agent runs your code) is still charged as usual.
        </p>
      </Panel>
    </>
  );
}

function ByokCard({ info, saved, inUse, onChanged }: { info: ByokProviderInfo; saved?: ByokKey; inUse: boolean; onChanged: (stillUsable: boolean) => Promise<void> }) {
  const [editing, setEditing] = useState(!saved);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, stillUsable = true) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onChanged(stillUsable);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-xl border border-line-soft p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-white">
            {info.label}
            {saved && inUse && <span className="ml-2 rounded-full bg-pink/15 px-2 py-0.5 text-[10px] font-semibold text-pink">In use</span>}
          </p>
          {saved ? (
            <p className="mt-0.5 font-mono text-xs text-slate">
              {saved.hint} · checked {timeAgo(saved.validatedAt)}
              {saved.lastUsedAt ? ` · last used ${timeAgo(saved.lastUsedAt)}` : ""}
            </p>
          ) : (
            <p className="mt-0.5 text-xs text-slate">Not added</p>
          )}
        </div>
        {saved && <Switch checked={saved.enabled} label={`Use my ${info.label} key`} disabled={busy} onChange={(v) => void run(() => byokApi.update(info.id, { enabled: v }), v)} />}
      </div>
      {saved?.problem && (
        <div className="mt-3">
          <Alert>{saved.problem.message}</Alert>
        </div>
      )}
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {saved && !editing && (
        <>
          <ModelChooser
            saved={saved}
            busy={busy}
            onPick={(id) => void run(() => byokApi.update(info.id, { model: id }))}
            onRefresh={() => void run(() => byokApi.refreshModels(info.id))}
          />
          <div className="mt-3 flex flex-wrap gap-3">
            <button type="button" className="btn-ghost px-3 py-2 text-xs" disabled={busy} onClick={() => setEditing(true)}>
              Replace key
            </button>
            <button
              type="button"
              className="btn-ghost px-3 py-2 text-xs text-danger"
              disabled={busy}
              onClick={async () => {
                if (await confirmDialog({ title: `Delete your ${info.label} key?`, body: "Codaq will stop using it. You can add it again any time.", confirmLabel: "Delete key", danger: true })) void run(() => byokApi.remove(info.id), false);
              }}
            >
              Delete
            </button>
          </div>
        </>
      )}
      {editing && (
        <form
          className="mt-3 space-y-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await run(() => byokApi.save(info.id, apiKey.trim()));
            if (ok) {
              setApiKey("");
              setEditing(false);
            }
          }}
        >
          <PasswordInput label={`${info.label} API key`} autoComplete="off" required minLength={16} value={apiKey} placeholder={info.usualPrefixes?.length ? `Usually starts with ${info.usualPrefixes.join(" or ")}` : undefined} onChange={(e) => setApiKey(e.target.value)} className="font-mono" />
          <p className="text-xs text-slate">
            {info.keyHelp} New key formats work too: {info.label} checks the key, and Codaq lists the models it can use.{" "}
            <a href={info.keyUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-pink hover:underline">
              Get a key <ExternalLink className="size-3" />
            </a>
          </p>
          <div className="flex gap-2">
            <button type="submit" className="btn-primary px-4 py-2 text-xs" disabled={busy}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : null} Check and save
            </button>
            {saved && (
              <button type="button" className="btn-ghost px-4 py-2 text-xs" disabled={busy} onClick={() => setEditing(false)}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}

const tokens = (n?: number) => (!n ? "" : n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M context` : `${Math.round(n / 1000)}K context`);

/** The models a saved key can use: search, pick one (tested with the provider first), refresh the list. */
function ModelChooser({ saved, busy, onPick, onRefresh }: { saved: ByokKey; busy: boolean; onPick: (id: string) => void; onRefresh: () => void }) {
  const [query, setQuery] = useState("");
  const [freeOnly, setFreeOnly] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const all: ByokModel[] = saved.models.some((m) => m.id === saved.model) ? saved.models : [{ id: saved.model, name: saved.model }, ...saved.models];
  const hasFree = all.some((m) => m.free);
  const q = query.trim().toLowerCase();
  const shown = all.filter((m) => (!freeOnly || m.free) && (!q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)));
  const current = all.find((m) => m.id === saved.model);
  return (
    <div className="mt-3 rounded-xl border border-line-soft bg-obsidian/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-2">
          Model: <span className="font-medium text-white">{current?.name ?? saved.model}</span>
          <span className="ml-1 font-mono text-[11px] text-slate">({saved.model})</span>
        </p>
        <button type="button" className="btn-ghost inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs" disabled={busy}
          onClick={() => {
            setPending(null);
            onRefresh();
          }}
          title="Ask the provider again which models this key can use">
          <RefreshCw className={cn("size-3.5", busy && !pending && "animate-spin")} /> Refresh models
        </button>
      </div>
      <p className="mt-1 text-[11px] text-slate">
        {all.length} model{all.length === 1 ? "" : "s"} available with this key
        {saved.modelsCheckedAt ? ` · list updated ${timeAgo(saved.modelsCheckedAt)}` : ""}. Codaq tests a model with your provider before switching to it.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-slate" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search models"
            aria-label="Search models"
            className="w-full rounded-lg border border-line-soft bg-obsidian py-1.5 pl-8 pr-2 text-xs text-white placeholder:text-slate focus:border-pink/60 focus:outline-none"
          />
        </label>
        {hasFree && (
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-2">
            <input type="checkbox" checked={freeOnly} onChange={(e) => setFreeOnly(e.target.checked)} className="accent-pink" /> Free only
          </label>
        )}
      </div>
      <ul role="listbox" aria-label="Models" className="mt-2 max-h-64 space-y-1 overflow-y-auto pr-1">
        {shown.length === 0 && <li className="px-2 py-3 text-xs text-slate">No models match.</li>}
        {shown.slice(0, 200).map((m) => {
          const selected = m.id === saved.model;
          return (
            <li key={m.id}>
              <button
                type="button"
                role="option"
                aria-selected={selected}
                disabled={busy || selected}
                onClick={() => {
                  setPending(m.id);
                  onPick(m.id);
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs transition",
                  selected ? "bg-pink/10 text-white" : "text-slate-2 hover:bg-white/5 hover:text-white",
                )}
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{m.name}</span>
                  <span className="block truncate font-mono text-[10px] text-slate">
                    {m.id}
                    {m.context ? ` · ${tokens(m.context)}` : ""}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {m.free && <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-400">Free</span>}
                  {pending === m.id && busy ? <Loader2 className="size-3.5 animate-spin" /> : selected ? <Check className="size-3.5 text-pink" /> : null}
                </span>
              </button>
            </li>
          );
        })}
        {shown.length > 200 && <li className="px-2 py-2 text-[11px] text-slate">Showing 200 of {shown.length}. Search to find more.</li>}
      </ul>
    </div>
  );
}

function NotificationsSection() {
  const { me, refresh } = useSession();
  const [sound, setSound] = useAgentSound();
  const [desktop, setDesktop] = useDesktopNotify();
  const [prefs, setPrefs] = useState(notificationPrefs(me.notificationPrefs as never));
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const save = async (next: typeof prefs) => {
    const before = prefs;
    setPrefs(next);
    setError(null);
    try {
      await notificationsApi.savePrefs(next);
      await refresh();
    } catch (e) {
      setPrefs(before);
      setError((e as Error).message);
    }
  };
  const row = (title: string, description: string, checked: boolean, onChange: (v: boolean) => void, opts: { disabled?: boolean; indent?: boolean } = {}) => (
    <div className={cn("flex items-start justify-between gap-4 rounded-xl border border-line-soft p-4", opts.indent && "ml-4 sm:ml-6")}>
      <div>
        <p className="text-sm font-medium text-white">{title}</p>
        <p className="mt-0.5 text-xs text-slate">{description}</p>
      </div>
      <Switch checked={checked} onChange={onChange} label={title} disabled={opts.disabled} />
    </div>
  );
  return (
    <>
      <Panel title="Agent notifications" description="On this device. Useful when you switch tabs while the agent works.">
        <div className="space-y-3">
          {row("Agent sound", "Play a sound when the agent needs your response.", sound, setSound)}
          {row("Browser notification", "Show a notification when the agent finishes or needs your response while Codaq is in the background.", desktop, async (v) => {
            if (!v) return setDesktop(false);
            if (typeof Notification === "undefined") return setBlocked(true);
            const p = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
            if (p === "granted") {
              setBlocked(false);
              setDesktop(true);
            } else setBlocked(true);
          })}
          {blocked && <p className="text-xs text-warning">Your browser is blocking notifications for Codaq. Allow them in the browser&apos;s site settings, then turn this on again.</p>}
        </div>
      </Panel>
      <Panel title="Email notifications" description={`Sent to ${me.email}. Security, sign-in and billing emails are always sent.`}>
        {error && <Alert>{error}</Alert>}
        <div className="space-y-3">
          {row("Product emails", "Your app's build status, recaps and other product updates.", prefs.productEmails, (v) => void save({ ...prefs, productEmails: v }))}
          {row("Agent run complete", "Email me when the agent finishes working on my app, so I can come back and see what was built.", prefs.productEmails && prefs.agentRunEmail, (v) => void save({ ...prefs, agentRunEmail: v }), { disabled: !prefs.productEmails, indent: true })}
          {row("Recap of recent work", "A short email every Sunday with what you built and ideas for next steps.", prefs.productEmails && prefs.recapEmail, (v) => void save({ ...prefs, recapEmail: v }), { disabled: !prefs.productEmails, indent: true })}
        </div>
      </Panel>
      <Panel title="Emails from the Codaq team" description="News, tips and offers. Important emails about your account, billing, security and policy changes are always sent.">
        <div className="space-y-3">
          {row("Promotional emails", "All of the emails below. Turn off to stop every one of them.", prefs.promoEmails, (v) => void save({ ...prefs, promoEmails: v }))}
          {EMAIL_TOPIC_IDS.map((t) => (
            <div key={t}>{row(EMAIL_TOPICS[t].label, EMAIL_TOPICS[t].description, prefs.promoEmails && prefs.topics[t], (v) => void save({ ...prefs, topics: { ...prefs.topics, [t]: v } }), { disabled: !prefs.promoEmails, indent: true })}</div>
          ))}
        </div>
      </Panel>
    </>
  );
}

function DeleteAccountPanel() {
  const { me } = useSession();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renewal, setRenewal] = useState<{ planName: string; renewsOn: string } | null>(null);
  const [cancelRenewal, setCancelRenewal] = useState(false);
  const matches = typed.trim().toLowerCase() === me.email.toLowerCase();

  useEffect(() => {
    if (!open) return;
    // Closing an account doesn't cancel a plan by itself, so say so when one will renew.
    api<{ subscription: { planName: string; status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: string } | null }>("/billing")
      .then((b) => {
        const s = b.subscription;
        if (s && (s.status === "active" || s.status === "past_due") && !s.cancelAtPeriodEnd) setRenewal({ planName: s.planName, renewsOn: new Date(s.currentPeriodEnd).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) });
      })
      .catch(() => undefined);
  }, [open]);
  return (
    <Panel
      danger
      title="Delete account"
      description="Your account is closed straight away: you're signed out everywhere and your published apps go offline. Everything is kept for 14 days in case you change your mind (contact support to restore it), then permanently deleted. Download your projects first if you want a copy. A paid plan keeps renewing unless you cancel it."
      footer={
        !open ? (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="btn border border-danger/50 px-4 py-2 text-[#ffb3c1] hover:bg-danger/10"
          >
            Delete account
          </button>
        ) : undefined
      }
    >
      {open && (
        <form
          className="max-w-md space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!matches) return;
            setBusy(true);
            setError(null);
            try {
              await account.deleteAccount(typed.trim(), cancelRenewal);
              await signOut().catch(() => undefined);
              router.replace("/");
            } catch (err) {
              setError((err as Error).message);
              setBusy(false);
            }
          }}
        >
          {error && <Alert>{error}</Alert>}
          {renewal && (
            <div className="rounded-xl border border-line-soft bg-obsidian/60 p-4 text-sm text-slate-2">
              <p>
                Your <span className="text-white">{renewal.planName}</span> plan renews on {renewal.renewsOn}. Closing your account doesn&apos;t cancel it: your card is still charged unless you cancel renewal.
              </p>
              <label className="mt-3 flex items-start gap-2 text-white">
                <input type="checkbox" className="mt-0.5" checked={cancelRenewal} onChange={(e) => setCancelRenewal(e.target.checked)} />
                Cancel my plan&apos;s renewal too
              </label>
            </div>
          )}
          <Input
            label={`Type ${me.email} to confirm`}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={!matches || busy}
              className="btn bg-danger px-4 py-2 text-white hover:bg-danger/90 disabled:opacity-50"
            >
              {busy && <Loader2 className="size-4 animate-spin" />} Close and
              delete my account
            </button>
            <button
              type="button"
              className="btn-ghost px-4 py-2"
              onClick={() => {
                setOpen(false);
                setTyped("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </Panel>
  );
}

interface ReferralDashboard {
  welcome: { status: ReferralDashboard["referrals"][number]["status"]; statusText: string; rewardMicro: number; joinedAt: string; activatedAt: string | null } | null;
  code: string;
  link: string;
  rewardMicro: number;
  totals: { signups: number; pending: number; active: number; pendingMicro: number; earnedMicro: number };
  referrals: { email: string; status: "pending" | "review" | "active" | "rejected" | "revoked"; statusText: string; joinedAt: string; activatedAt: string | null; rewardMicro: number }[];
}

const REFERRAL_STATUS: Record<ReferralDashboard["referrals"][number]["status"], { label: string; cls: string }> = {
  pending: { label: "Pending", cls: "text-warning" },
  review: { label: "Checking", cls: "text-warning" },
  active: { label: "Credit added", cls: "text-success" },
  rejected: { label: "Not eligible", cls: "text-slate" },
  revoked: { label: "Removed", cls: "text-danger" },
};

function ReferralsSection() {
  const [data, setData] = useState<ReferralDashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<ReferralDashboard>("/me/referrals").then(setData, (e) => setError((e as Error).message));
  }, []);
  if (error) return <Panel title="Referrals"><p className="text-sm text-danger">{error}</p></Panel>;
  if (!data) return <Panel title="Referrals"><Loader2 className="size-4 animate-spin text-slate" /></Panel>;
  const reward = formatUsd(data.rewardMicro, { precision: 0 });
  return (
    <>
      {data.welcome && (
        <Panel title="Your welcome reward" description={`You joined with a friend's link, so ${reward} in building credit is waiting for you. It activates when you subscribe to a paid plan.`}>
          <p className={`text-sm font-medium ${REFERRAL_STATUS[data.welcome.status].cls}`}>{REFERRAL_STATUS[data.welcome.status].label}</p>
          <p className="mt-1 text-sm text-slate-2">{data.welcome.statusText}</p>
        </Panel>
      )}
      <Panel title="Your referral link" description={`Share it with friends. Each friend who joins gets ${reward} when they subscribe. You get ${reward} once they've subscribed and you're on a paid plan too.`}>
        <div className="flex items-center rounded-lg border border-line-soft bg-obsidian/60 px-3 py-2">
          <span className="truncate font-mono text-sm text-white">{data.link}</span>
          <CopyButton value={data.link} />
        </div>
        <p className="mt-2 text-xs text-slate">Code: <span className="font-mono text-slate-2">{data.code}</span></p>
      </Panel>
      <Panel title="Your referrals">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ["Sign-ups", String(data.totals.signups)],
            ["Pending", `${data.totals.pending} (${formatUsd(data.totals.pendingMicro, { precision: 0 })})`],
            ["Activated", String(data.totals.active)],
            ["Credit earned", formatUsd(data.totals.earnedMicro, { precision: 0 })],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg border border-line-soft bg-obsidian/60 p-3">
              <p className="text-xs text-slate">{label}</p>
              <p className="mt-1 font-mono text-lg text-white">{value}</p>
            </div>
          ))}
        </div>
        {data.referrals.length === 0 ? (
          <p className="mt-4 text-sm text-slate">No one has signed up with your link yet.</p>
        ) : (
          <ul className="mt-4 divide-y divide-line-soft">
            {data.referrals.map((r, i) => (
              <li key={i} className="flex items-start justify-between gap-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <p className="truncate text-white">{r.email}</p>
                  <p className="text-xs text-slate">{r.statusText}</p>
                </div>
                <div className="shrink-0 text-right">
                  <p className={`text-xs font-medium ${REFERRAL_STATUS[r.status].cls}`}>{REFERRAL_STATUS[r.status].label}</p>
                  <p className="text-[11px] text-slate">{new Date(r.activatedAt ?? r.joinedAt).toLocaleDateString()}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="How it works">
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-slate-2">
          <li>Each friend who signs up with your link gets {reward} when they subscribe to a paid plan.</li>
          <li>You get {reward} for that friend once they&apos;ve paid and you&apos;re on a paid plan too. If you already pay, yours activates as soon as they pay. Until then it shows as pending.</li>
          <li>The credit is for building on Codaq. It isn&apos;t paid out as cash and stays in your balance when your plan renews.</li>
          <li>If a payment that unlocked a reward is refunded or disputed, that reward is removed. Referring yourself or creating accounts to collect rewards isn&apos;t allowed.</li>
        </ul>
      </Panel>
    </>
  );
}

interface SpendingStatus {
  enabled: boolean;
  capMicro: number | null;
  usedMicro: number;
  remainingMicro: number | null;
  paused: boolean;
  warnAtPct: number[];
  maxConcurrent: number | null;
  planMaxConcurrent: number;
  resetsAt: string;
  options: { presetsUsd: number[]; minUsd: number; maxUsd: number; allowCustom: boolean; maxWarnings: number };
}

/** The customer's own monthly AI spending limit: usage, what's left, warnings, tasks at once. */
function SpendingLimitSection() {
  const [st, setSt] = useState<SpendingStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<string>("none"); // "none" | preset | "custom"
  const [custom, setCustom] = useState("");
  const [warn, setWarn] = useState("");
  const [conc, setConc] = useState<string>("");
  const load = useCallback(async () => {
    const s = await api<SpendingStatus>("/me/spending");
    setSt(s);
    const usd = s.capMicro ? s.capMicro / 1e6 : null;
    setChoice(usd === null ? "none" : s.options.presetsUsd.includes(usd) ? String(usd) : "custom");
    setCustom(usd !== null && !s.options.presetsUsd.includes(usd) ? String(usd) : "");
    setWarn(s.warnAtPct.join(", "));
    setConc(s.maxConcurrent ? String(s.maxConcurrent) : "");
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load().catch((e) => setError((e as Error).message));
  }, [load]);
  if (error && !st) return <Panel title="Spending limit"><p className="text-sm text-danger">{error}</p></Panel>;
  if (!st) return <Panel title="Spending limit"><Loader2 className="size-4 animate-spin text-slate" /></Panel>;
  if (!st.enabled) return null;
  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const capUsd = choice === "none" ? null : choice === "custom" ? Number(custom) : Number(choice);
      const warnAtPct = warn.split(",").map((x) => Math.round(Number(x.trim()))).filter((x) => x >= 1 && x <= 100);
      const s = await api<SpendingStatus>("/me/spending", { method: "PUT", body: { capUsd, warnAtPct, maxConcurrent: conc ? Number(conc) : null } });
      setSt(s);
      setSaved("Saved.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const pct = st.capMicro ? Math.min(100, Math.round((st.usedMicro / st.capMicro) * 100)) : 0;
  return (
    <Panel
      title="Spending limit"
      description="Set the most you want to spend on AI building each month. When it's reached, new AI tasks pause until you raise it or the month resets. Free security fixes don't count."
      footer={
        <button type="button" className="btn-primary px-4 py-2 text-sm" disabled={busy} onClick={() => void save()}>
          {busy && <Loader2 className="size-4 animate-spin" />} Save limit
        </button>
      }
    >
      <div className="rounded-lg border border-line-soft bg-obsidian/60 p-3">
        <div className="flex items-baseline justify-between text-sm">
          <span className="text-slate-2">Used this month</span>
          <span className="font-mono text-white">
            {formatUsd(st.usedMicro)}
            {st.capMicro ? ` of ${formatUsd(st.capMicro, { precision: 0 })}` : ""}
          </span>
        </div>
        {st.capMicro && (
          <>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/[0.06]">
              <div className={cn("h-full rounded-full", st.paused ? "bg-danger" : pct >= 80 ? "bg-warning" : "bg-pink")} style={{ width: `${pct}%` }} />
            </div>
            <p className={cn("mt-2 text-xs", st.paused ? "text-danger" : "text-slate")}>
              {st.paused ? "Limit reached: new AI tasks are paused. " : `${formatUsd(st.remainingMicro ?? 0)} left. `}
              Resets {new Date(st.resetsAt).toLocaleDateString()}.
            </p>
          </>
        )}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {[["none", "No limit"], ...st.options.presetsUsd.map((p) => [String(p), `$${p}`]), ...(st.options.allowCustom ? [["custom", "Custom"]] : [])].map(([id, label]) => (
          <button key={id} type="button" onClick={() => setChoice(id!)} className={cn("rounded-full border px-3.5 py-1.5 text-sm transition", choice === id ? "border-pink bg-pink/15 text-white" : "border-line text-slate-2 hover:text-white")}>
            {label}
          </button>
        ))}
      </div>
      {choice === "custom" && (
        <div className="mt-3 max-w-xs">
          <Input label={`Amount in USD ($${st.options.minUsd}–$${st.options.maxUsd})`} type="number" min={st.options.minUsd} max={st.options.maxUsd} value={custom} onChange={(e) => setCustom(e.target.value)} />
        </div>
      )}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Input label={`Warn me at (% of the limit, up to ${st.options.maxWarnings})`} className="font-mono" value={warn} onChange={(e) => setWarn(e.target.value)} placeholder="50, 80, 100" />
        <label className="block">
          <span className="text-xs text-slate">Tasks at once (your plan allows {st.planMaxConcurrent})</span>
          <select value={conc} onChange={(e) => setConc(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-charcoal px-3 py-2 text-sm text-white">
            <option value="">Plan maximum</option>
            {Array.from({ length: st.planMaxConcurrent }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </label>
      </div>
      {error && <p className="mt-3 text-sm text-danger">{error}</p>}
      {saved && <p className="mt-3 text-sm text-success">{saved}</p>}
    </Panel>
  );
}
