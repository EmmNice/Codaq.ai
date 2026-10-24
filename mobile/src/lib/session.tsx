import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { accountApi, ApiError, projectsApi, type Me, type Project } from "./api";
import { currentSession, signOut as cognitoSignOut } from "./auth";
import { userMessage } from "./errors";

type Status = "loading" | "signedOut" | "signedIn";

interface SessionValue {
  status: Status;
  me: Me | null;
  projects: Project[];
  error: string | null;
  /** Call after a successful Cognito sign-in. */
  signedIn: () => Promise<void>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  setBalance: (micro: number) => void;
  setMe: (me: Me) => void;
}

const Ctx = createContext<SessionValue | null>(null);

export function useSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}

/** The signed-in account. Throws if used on a screen that isn't behind the sign-in guard. */
export function useMe(): Me {
  const { me } = useSession();
  if (!me) throw new Error("useMe needs a signed-in session");
  return me;
}

async function loadMe(): Promise<Me> {
  // The profile is created by a Cognito trigger right after email confirmation; retry briefly.
  for (let i = 0; ; i++) {
    try {
      return await accountApi.me();
    } catch (e) {
      if (e instanceof ApiError && e.code === "PROFILE_NOT_FOUND" && i < 4) {
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      throw e;
    }
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>("loading");
  const [me, setMe] = useState<Me | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => setMe(await loadMe()), []);
  const refreshProjects = useCallback(async () => {
    const list = (await projectsApi.list()).projects;
    setProjects([...list].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")));
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [profile] = await Promise.all([loadMe(), refreshProjects()]);
      setMe(profile);
      setStatus("signedIn");
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.code === "ACCOUNT_CLOSED")) {
        await cognitoSignOut().catch(() => undefined);
        setStatus("signedOut");
      } else {
        // Keep the user signed in (e.g. offline); the home screen shows the error with a retry.
        setError(userMessage(e));
        setStatus("signedIn");
      }
    }
  }, [refreshProjects]);

  useEffect(() => {
    void (async () => {
      if (await currentSession()) await load();
      else setStatus("signedOut");
    })();
  }, [load]);

  const signOut = useCallback(async () => {
    await cognitoSignOut().catch(() => undefined);
    setMe(null);
    setProjects([]);
    setStatus("signedOut");
  }, []);

  const value = useMemo<SessionValue>(
    () => ({
      status,
      me,
      projects,
      error,
      signedIn: load,
      signOut,
      refresh: async () => {
        if (!me) return load();
        await refresh();
      },
      refreshProjects,
      setBalance: (balanceMicro) => setMe((m) => (m ? { ...m, balanceMicro } : m)),
      setMe,
    }),
    [status, me, projects, error, load, signOut, refresh, refreshProjects],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
