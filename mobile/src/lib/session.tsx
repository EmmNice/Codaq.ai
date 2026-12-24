import AsyncStorage from "@react-native-async-storage/async-storage";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { accountApi, ApiError, projectsApi, workspacesApi, type Me, type Project, type Workspace } from "./api";
import { sessionState, signOut as cognitoSignOut } from "./auth";
import { resetByok } from "./byok";
import { isNetworkError, userMessage } from "./errors";

type Status = "loading" | "signedOut" | "signedIn";
export const PERSONAL = "personal";

interface SessionValue {
  status: Status;
  me: Me | null;
  /** Projects in the current workspace (like the web: personal = your own, not shared ones). */
  projects: Project[];
  /** Every project you can open, across workspaces. */
  allProjects: Project[];
  workspaces: Workspace[];
  /** "personal" or a workspace id. */
  workspaceId: string;
  workspace: Workspace | null;
  setWorkspaceId: (id: string) => void;
  refreshWorkspaces: () => Promise<void>;
  error: string | null;
  /** True while showing the saved copy because Codaq couldn't be reached. */
  stale: boolean;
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

/**
 * Offline start: the last account and project list, so the app opens instantly and still works
 * as a read-only list on a bad connection. Stored per account (key includes the Cognito sub) in
 * app-private storage (allowBackup=false), and deleted on log out, so a second person signing in
 * on the same phone never sees the first person's projects. No tokens or file contents here.
 */
const CACHE_PREFIX = "codaq:cache:v1:";
const LAST_SUB = "codaq:last-sub";
const WORKSPACE_PREFIX = "codaq:workspace:";
/** Per-user UI state written elsewhere (sidebar pins); removed on log out too. */
const USER_KEYS = ["codaq:pinned-projects"];

interface Cached {
  me: Me;
  projects: Project[];
  workspaces: Workspace[];
  savedAt: string;
}

const byRecent = (list: Project[]) => [...list].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));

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

async function readCache(): Promise<Cached | null> {
  try {
    const sub = await AsyncStorage.getItem(LAST_SUB);
    if (!sub) return null;
    const raw = await AsyncStorage.getItem(CACHE_PREFIX + sub);
    const c = raw ? (JSON.parse(raw) as Cached) : null;
    return c?.me?.sub === sub ? c : null;
  } catch {
    return null;
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>("loading");
  const [me, setMe] = useState<Me | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceIdState] = useState(PERSONAL);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const subRef = useRef<string | null>(null);

  const setWorkspaceId = useCallback((id: string) => {
    setWorkspaceIdState(id);
    if (subRef.current) void AsyncStorage.setItem(WORKSPACE_PREFIX + subRef.current, id).catch(() => undefined);
  }, []);

  const refresh = useCallback(async () => setMe(await loadMe()), []);
  const refreshProjects = useCallback(async () => {
    setProjects(byRecent((await projectsApi.list()).projects));
    setStale(false);
  }, []);
  const refreshWorkspaces = useCallback(async () => {
    const list = (await workspacesApi.list()).workspaces;
    setWorkspaces(list);
    // The saved workspace may be gone (deleted, access removed): fall back to personal.
    const saved = subRef.current ? await AsyncStorage.getItem(WORKSPACE_PREFIX + subRef.current).catch(() => null) : null;
    setWorkspaceIdState(saved && list.some((w) => w.workspaceId === saved) ? saved : PERSONAL);
  }, []);

  const showCache = useCallback(async (reason: string) => {
    const c = await readCache();
    if (!c) return false;
    subRef.current = c.me.sub;
    setMe(c.me);
    setProjects(byRecent(c.projects));
    setWorkspaces(c.workspaces ?? []);
    const saved = await AsyncStorage.getItem(WORKSPACE_PREFIX + c.me.sub).catch(() => null);
    setWorkspaceIdState(saved && (c.workspaces ?? []).some((w) => w.workspaceId === saved) ? saved : PERSONAL);
    setStale(true);
    setError(reason);
    setStatus("signedIn");
    return true;
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const profile = await loadMe();
      subRef.current = profile.sub;
      // A different account than the cached one: drop the other account's saved data first.
      const last = await AsyncStorage.getItem(LAST_SUB).catch(() => null);
      if (last && last !== profile.sub) await AsyncStorage.removeItem(CACHE_PREFIX + last).catch(() => undefined);
      await AsyncStorage.setItem(LAST_SUB, profile.sub).catch(() => undefined);
      const [list] = await Promise.all([projectsApi.list(), refreshWorkspaces().catch(() => undefined)]);
      setMe(profile);
      setProjects(byRecent(list.projects));
      setStale(false);
      setStatus("signedIn");
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.code === "ACCOUNT_CLOSED")) {
        await cognitoSignOut().catch(() => undefined);
        setStatus("signedOut");
      } else if (!(isNetworkError(e) || (e instanceof ApiError && (e.status === 0 || e.status >= 500)) ? await showCache(userMessage(e)) : false)) {
        // Keep the user signed in (e.g. offline with no saved copy); home shows the error with a retry.
        setError(userMessage(e));
        setStatus("signedIn");
      }
    }
  }, [refreshWorkspaces, showCache]);

  // Save the latest copy for the next offline start.
  useEffect(() => {
    if (!me || stale) return;
    const c: Cached = { me, projects, workspaces, savedAt: new Date().toISOString() };
    void AsyncStorage.setItem(CACHE_PREFIX + me.sub, JSON.stringify(c)).catch(() => undefined);
  }, [me, projects, workspaces, stale]);

  useEffect(() => {
    void (async () => {
      const s = await sessionState();
      if (s === "valid") await load();
      else if (s === "offline" && (await showCache("You're offline. Showing your projects from the last time you were connected."))) return;
      else if (s === "offline") {
        setError(null);
        setStatus("signedIn");
      } else setStatus("signedOut");
    })();
  }, [load, showCache]);

  const signOut = useCallback(async () => {
    const sub = subRef.current;
    await cognitoSignOut().catch(() => undefined);
    await AsyncStorage.multiRemove([LAST_SUB, ...USER_KEYS, ...(sub ? [CACHE_PREFIX + sub, WORKSPACE_PREFIX + sub] : [])]).catch(() => undefined);
    subRef.current = null;
    resetByok();
    setMe(null);
    setProjects([]);
    setWorkspaces([]);
    setWorkspaceIdState(PERSONAL);
    setStale(false);
    setError(null);
    setStatus("signedOut");
  }, []);

  const value = useMemo<SessionValue>(
    () => ({
      status,
      me,
      projects: projects.filter((p) => (workspaceId === PERSONAL ? !p.workspaceId && (p.role ?? "owner") === "owner" : p.workspaceId === workspaceId)),
      allProjects: projects,
      workspaces,
      workspaceId,
      workspace: workspaces.find((w) => w.workspaceId === workspaceId) ?? null,
      setWorkspaceId,
      refreshWorkspaces,
      error,
      stale,
      signedIn: load,
      signOut,
      refresh: async () => {
        if (!me || stale) return load();
        await refresh();
      },
      refreshProjects,
      setBalance: (balanceMicro) => setMe((m) => (m ? { ...m, balanceMicro } : m)),
      setMe,
    }),
    [status, me, projects, workspaces, workspaceId, setWorkspaceId, refreshWorkspaces, error, stale, load, signOut, refresh, refreshProjects],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
