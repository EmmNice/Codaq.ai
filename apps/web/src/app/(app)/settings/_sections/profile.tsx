"use client";

import { useEffect, useState } from "react";
import { Copy, Loader2 } from "lucide-react";
import { Alert, cn, Input } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { account, onboardingApi } from "@/lib/api";
import { Panel } from "./ui";

const USERNAME = /^[a-z0-9][a-z0-9_-]{1,28}[a-z0-9]$/;

export function ProfileSection() {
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
