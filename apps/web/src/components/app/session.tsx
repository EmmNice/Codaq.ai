"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Logo } from "@codaq/ui";
import { Spinner } from "@codaq/ui";
import { api, ApiError, type Me, type Project } from "@/lib/api";
import { currentSession, signOut } from "@/lib/auth";

interface SessionValue {
  me: Me;
  projects: Project[];
  refresh: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  setBalance: (micro: number) => void;
  logout: () => Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    // Profile creation happens in a Cognito trigger right after verification; retry briefly.
    for (let i = 0; i < 5; i++) {
      try {
        setMe(await api<Me>("/me"));
        return;
      } catch (e) {
        if (e instanceof ApiError && e.code === "PROFILE_NOT_FOUND" && i < 4) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        throw e;
      }
    }
  }, []);
  const refreshProjects = useCallback(async () => {
    setProjects((await api<{ projects: Project[] }>("/projects")).projects);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const session = await currentSession();
      if (!session) {
        router.replace(`/login?next=${encodeURIComponent(pathname + window.location.search)}`);
        return;
      }
      try {
        await Promise.all([refresh(), refreshProjects()]);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const logout = useCallback(async () => {
    await signOut();
    router.replace("/login");
  }, [router]);

  if (error) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
        <Logo />
        <p className="max-w-sm text-sm text-slate">{error}</p>
        <div className="flex gap-2">
          <button className="btn-outline" onClick={() => window.location.reload()}>
            Try again
          </button>
          <button className="btn-ghost" onClick={logout}>
            Log out
          </button>
        </div>
      </div>
    );
  }
  if (!me) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner className="size-7" />
      </div>
    );
  }
  return (
    <Ctx.Provider
      value={{
        me,
        projects,
        refresh,
        refreshProjects,
        setBalance: (balanceMicro) => setMe((m) => (m ? { ...m, balanceMicro } : m)),
        logout,
      }}
    >
      {children}
    </Ctx.Provider>
  );
}
