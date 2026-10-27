"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Spinner } from "@codaq/ui";
import { adminApi, type Staff } from "@/lib/admin-api";
import { session, signOut } from "@/lib/auth";
import { getConfig } from "@/lib/config";

/** Staff are signed out after this long without interaction. */
const IDLE_TIMEOUT_MS = 30 * 60_000;
/** Last activity, kept across reloads so reopening a tab after a long break still signs out. */
const LAST_ACTIVE_KEY = "codaq-console-last-active";
const readLastActive = () => Number(window.sessionStorage.getItem(LAST_ACTIVE_KEY) ?? 0);
const markActive = () => window.sessionStorage.setItem(LAST_ACTIVE_KEY, String(Date.now()));

interface StaffContext {
  staff: Staff;
  stage: string;
  logout: () => Promise<void>;
  /** After the staff member edits their profile. */
  setStaff: (s: Staff) => void;
}

const Ctx = createContext<StaffContext | null>(null);

export function useStaff() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useStaff must be used inside <StaffSession>");
  return v;
}

export function StaffSession({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [value, setValue] = useState<StaffContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastActivity = useRef(0);

  const logout = useCallback(async () => {
    await signOut();
    router.replace("/login");
  }, [router]);

  useEffect(() => {
    (async () => {
      // A tab reopened after a long break: the idle limit counts from the last activity, not now.
      const last = readLastActive();
      if (last && Date.now() - last > IDLE_TIMEOUT_MS) {
        await signOut();
        router.replace(`/login?next=${encodeURIComponent(pathname)}`);
        return;
      }
      lastActivity.current = Date.now();
      markActive();
      if (!(await session())) {
        router.replace(`/login?next=${encodeURIComponent(pathname)}`);
        return;
      }
      try {
        const [{ staff }, config] = await Promise.all([adminApi.me(), getConfig()]);
        setValue({ staff, stage: config.stage, logout, setStaff: (next) => setValue((v) => (v ? { ...v, staff: next } : v)) });
      } catch (e) {
        setError((e as Error).message);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Idle timeout.
  useEffect(() => {
    let saved = 0;
    const touch = () => {
      lastActivity.current = Date.now();
      if (lastActivity.current - saved > 15_000) {
        saved = lastActivity.current;
        markActive();
      }
    };
    const events = ["mousemove", "keydown", "click", "scroll"] as const;
    events.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    const timer = setInterval(() => {
      if (Date.now() - lastActivity.current > IDLE_TIMEOUT_MS) void logout();
    }, 30_000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, touch));
      clearInterval(timer);
    };
  }, [logout]);

  if (error) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="max-w-md text-slate-2">{error}</p>
        <button className="btn-outline" onClick={() => void logout()}>
          Sign out
        </button>
      </div>
    );
  }
  if (!value) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner className="size-7" />
      </div>
    );
  }
  // Accountability: nobody uses the console until their profile has a full name.
  if (!value.staff.profileComplete) {
    return (
      <Ctx.Provider value={value}>
        <CompleteProfile />
      </Ctx.Provider>
    );
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** First sign-in: the staff member's full name (and job title) before anything else. */
function CompleteProfile() {
  const { staff, setStaff, logout } = useStaff();
  const [fullName, setFullName] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { profile } = await adminApi.updateProfile({ fullName: fullName.trim(), title: title.trim() || undefined });
      setStaff({ ...staff, name: profile.fullName, title: profile.title, departments: profile.departments, profileComplete: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <form onSubmit={save} className="w-full max-w-md space-y-4 rounded-2xl border border-line-soft bg-charcoal p-6">
        <div>
          <h1 className="text-xl font-semibold text-white">Complete your staff profile</h1>
          <p className="mt-1 text-sm text-slate">Your full name is shown on everything you do in the console: the audit log, ticket history and hand-overs. You need it before you can continue.</p>
        </div>
        <p className="text-xs text-slate">Signed in as {staff.email}</p>
        <label className="block">
          <span className="text-xs font-medium text-slate-2">Full name (first and last)</span>
          <input autoFocus required value={fullName} maxLength={80} onChange={(e) => setFullName(e.target.value)} autoComplete="name" className="mt-1.5 w-full rounded-lg border border-line bg-obsidian px-3 py-2 text-base text-white outline-none focus:border-accent/70 sm:text-sm" />
        </label>
        <label className="block">
          <span className="text-xs font-medium text-slate-2">Job title (optional)</span>
          <input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Support lead" className="mt-1.5 w-full rounded-lg border border-line bg-obsidian px-3 py-2 text-base text-white outline-none focus:border-accent/70 sm:text-sm" />
        </label>
        {error && <p className="text-sm text-danger">{error}</p>}
        <div className="flex items-center gap-3">
          <button type="submit" disabled={busy || fullName.trim().split(/\s+/).length < 2} className="btn-primary flex-1 py-2.5">
            {busy ? "Saving…" : "Save and continue"}
          </button>
          <button type="button" onClick={() => void logout()} className="btn-ghost px-3 py-2.5 text-sm">
            Sign out
          </button>
        </div>
      </form>
    </div>
  );
}
