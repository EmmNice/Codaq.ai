"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Spinner } from "@codaq/ui";
import { adminApi, type Staff } from "@/lib/admin-api";
import { session, signOut } from "@/lib/auth";
import { getConfig } from "@/lib/config";

/** Staff are signed out after this long without interaction. */
const IDLE_TIMEOUT_MS = 30 * 60_000;

interface StaffContext {
  staff: Staff;
  stage: string;
  logout: () => Promise<void>;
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
    lastActivity.current = Date.now();
    (async () => {
      if (!(await session())) {
        router.replace(`/login?next=${encodeURIComponent(pathname)}`);
        return;
      }
      try {
        const [{ staff }, config] = await Promise.all([adminApi.me(), getConfig()]);
        setValue({ staff, stage: config.stage, logout });
      } catch (e) {
        setError((e as Error).message);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Idle timeout.
  useEffect(() => {
    const touch = () => (lastActivity.current = Date.now());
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
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
