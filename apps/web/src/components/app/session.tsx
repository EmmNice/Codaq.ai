"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Logo } from "@codaq/ui";
import { Spinner } from "@codaq/ui";
import { api, ApiError, workspacesApi, type Me, type Project, type Workspace } from "@/lib/api";
import { currentSession, signOut } from "@/lib/auth";

interface SessionValue {
  me: Me;
  /** Every project the account can open (own and shared). */
  allProjects: Project[];
  /** Projects in the current workspace. */
  projects: Project[];
  workspaces: Workspace[];
  /** "personal" or a workspace id. */
  workspaceId: string;
  workspace: Workspace | null;
  setWorkspaceId: (id: string) => void;
  refreshWorkspaces: () => Promise<void>;
  refresh: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  setBalance: (micro: number) => void;
  logout: () => Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);

const OWNER_KEY = "codaq:owner";
const WORKSPACE_KEY = "codaq:workspace";

/** New accounts go through onboarding; accounts that already built something are never sent back. */
export function needsOnboarding(me: Me, projectCount: number) {
  return !me.onboardedAt && me.promptCount === 0 && projectCount === 0;
}
/**
 * Browser storage (pinned projects, pending prompt, history trail…) belongs to one account.
 * When a different account signs in on this browser, everything Codaq stored is cleared first.
 */
function forgetOtherAccount(sub: string) {
  try {
    const previous = localStorage.getItem(OWNER_KEY);
    if (previous === sub) return;
    // First sign-in on this browser: keep what was saved while signed out (e.g. the prompt typed
    // on the landing page). Only another account's data is cleared.
    if (previous) for (const store of [localStorage, sessionStorage]) {
      for (const k of Object.keys(store)) if (k.startsWith("codaq:")) store.removeItem(k);
    }
    localStorage.setItem(OWNER_KEY, sub);
  } catch {
    /* storage unavailable */
  }
}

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
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceIdState] = useState("personal");
  const setWorkspaceId = useCallback((id: string) => {
    setWorkspaceIdState(id);
    try {
      localStorage.setItem(WORKSPACE_KEY, id);
    } catch {
      /* ignore */
    }
  }, []);
  const refreshWorkspaces = useCallback(async () => {
    const list = (await workspacesApi.list()).workspaces;
    setWorkspaces(list);
    // The saved workspace may be gone (deleted, access removed): fall back to personal.
    const saved = typeof window !== "undefined" ? localStorage.getItem(WORKSPACE_KEY) : null;
    setWorkspaceIdState(saved && list.some((w) => w.workspaceId === saved) ? saved : "personal");
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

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
        await Promise.all([refresh(), refreshProjects(), refreshWorkspaces().catch(() => undefined)]);
        if (!cancelled) setReady(true);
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
  if (me && typeof window !== "undefined") forgetOtherAccount(me.sub);
  if (me && ready && needsOnboarding(me, projects.length) && pathname !== "/onboarding" && pathname !== "/invite") {
    router.replace("/onboarding");
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner className="size-7" />
      </div>
    );
  }
  if (!me || !ready) {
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
        allProjects: projects,
        projects: projects.filter((p) => (workspaceId === "personal" ? !p.workspaceId && (p.role ?? "owner") === "owner" : p.workspaceId === workspaceId)),
        workspaces,
        workspaceId,
        workspace: workspaces.find((w) => w.workspaceId === workspaceId) ?? null,
        setWorkspaceId,
        refreshWorkspaces,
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
