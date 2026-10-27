import * as WebBrowser from "expo-web-browser";
import { router, usePathname, useGlobalSearchParams } from "expo-router";
import { Check, ChevronDown, ChevronsUpDown, Download, Home, Layers, LifeBuoy, Library, Lock, LogOut, Menu, MoreHorizontal, Monitor, Moon, Pin, PinOff, Plus, Rocket, Search, Settings, Settings2, Sparkles, Sun, Users, X } from "lucide-react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Animated, Modal, Pressable, ScrollView, TextInput, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatUsd } from "@codaq/core";
import { firstPlanWith, useAppConfig } from "@/lib/app-config";
import { workspacesApi } from "@/lib/api";
import { useDeviceLayout } from "@/lib/device";
import { userMessage } from "@/lib/errors";
import { config } from "@/lib/config";
import { PERSONAL, useSession } from "@/lib/session";
import { fonts, radius, useTheme, useThemeChoice, type ThemeChoice } from "@/lib/theme";
import { timeAgo } from "@/lib/time";
import { LogoMark } from "./logo";
import { NewProjectSheet } from "./new-project";
import { NotificationBell } from "./notification-bell";
import { OfflineBanner } from "./offline-banner";
import { Button, Text } from "./ui";

/**
 * Port of apps/web/src/components/app/sidebar.tsx as the phone drawer it becomes on the web:
 * search, workspace, New project, Home / Library, recent projects (pinnable), help links,
 * "Manage your plan" and the account menu (Settings, theme, log out). Everything opens inside
 * the app except Help & support (a web page).
 *
 * Phones get the drawer; wide windows (tablets, open foldables, landscape ≥ 900dp) get the
 * sidebar pinned on the left like the web's desktop layout (see lib/device.ts).
 */
interface ShellValue {
  openMenu: () => void;
  openNewProject: () => void;
  /** The sidebar is always visible (wide window): screens hide their menu button. */
  persistent: boolean;
}
const Ctx = createContext<ShellValue>({ openMenu: () => undefined, openNewProject: () => undefined, persistent: false });
export const useShell = () => useContext(Ctx);

const PIN_KEY = "codaq:pinned-projects";

function NavItem({ label, icon: Icon, active, onPress, external }: { label: string; icon: typeof Home; active?: boolean; onPress: () => void; external?: boolean }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole={external ? "link" : "button"}
      accessibilityState={{ selected: Boolean(active) }}
      onPress={onPress}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, borderRadius: radius.lg, paddingHorizontal: 12, paddingVertical: 9, backgroundColor: active ? t.fillActive : pressed ? t.fill : "transparent" })}
    >
      <Icon size={18} strokeWidth={1.75} color={active ? t.pink : t.slate} />
      <Text tone={active ? "white" : "slate2"} weight={active ? "500" : "400"} style={{ fontSize: 15 }}>
        {label}
      </Text>
    </Pressable>
  );
}

function ThemeRow() {
  const t = useTheme();
  const [choice, setChoice] = useThemeChoice();
  const opts: { id: ThemeChoice; icon: typeof Sun; label: string }[] = [
    { id: "light", icon: Sun, label: "Light" },
    { id: "dark", icon: Moon, label: "Dark" },
    { id: "system", icon: Monitor, label: "System" },
  ];
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 8 }}>
      <Text style={{ fontSize: 14 }}>Theme</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="Theme" style={{ flexDirection: "row", borderRadius: radius.lg, borderWidth: 1, borderColor: t.line, padding: 2 }}>
        {opts.map((o) => (
          <Pressable
            key={o.id}
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityState={{ checked: choice === o.id }}
            onPress={() => setChoice(o.id)}
            style={{ borderRadius: 6, padding: 6, backgroundColor: choice === o.id ? t.fillActive : "transparent" }}
          >
            <o.icon size={14} color={choice === o.id ? t.white : t.slate} />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** Web WorkspaceSwitcher: personal plus created and shared workspaces. Creating needs Pro. */
function WorkspaceSwitcher({ onNavigate }: { onNavigate: (path: Parameters<typeof router.navigate>[0]) => void }) {
  const t = useTheme();
  const { me, workspaces, workspaceId, setWorkspaceId, refreshWorkspaces, workspace } = useSession();
  const cfg = useAppConfig();
  const unlock = firstPlanWith(cfg, (l) => l.extraWorkspaces > 0);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!me) return null;
  const canCreate = (me.limits?.extraWorkspaces ?? 0) > 0;
  const label = workspace?.name ?? "Personal workspace";
  const initial = (workspace?.name ?? me.name ?? me.email).charAt(0).toUpperCase();

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const { workspace: w } = await workspacesApi.create(name.trim());
      await refreshWorkspaces();
      setWorkspaceId(w.workspaceId);
      setCreating(false);
      setName("");
      setOpen(false);
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const row = { flexDirection: "row", alignItems: "center", gap: 10, borderRadius: radius.lg, paddingHorizontal: 10, paddingVertical: 9 } as const;
  return (
    <View style={{ marginTop: 12 }}>
      <Pressable
        testID="workspace-switcher"
        accessibilityRole="button"
        accessibilityLabel={`Workspace: ${label}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        style={{ flexDirection: "row", alignItems: "center", gap: 10, borderRadius: radius.full, borderWidth: 1, borderColor: t.line, backgroundColor: t.fill, paddingLeft: 6, paddingRight: 12, paddingVertical: 6 }}
      >
        <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: t.pink, alignItems: "center", justifyContent: "center" }}>
          <Text weight="600" style={{ color: "#fff", fontSize: 13 }}>{initial}</Text>
        </View>
        <Text tone="white" numberOfLines={1} style={{ fontSize: 15, flex: 1 }}>{label}</Text>
        <ChevronsUpDown size={16} color={t.slate} />
      </Pressable>
      {open ? (
        <View accessibilityRole="menu" style={{ marginTop: 8, borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.charcoal2, padding: 6 }}>
          <Text tone="slate" weight="600" style={{ paddingHorizontal: 10, paddingTop: 4, paddingBottom: 6, fontSize: 11, letterSpacing: 1.1, textTransform: "uppercase" }}>Workspaces</Text>
          {[{ workspaceId: PERSONAL, name: "Personal workspace", role: "owner" as const }, ...workspaces].map((w) => (
            <Pressable
              key={w.workspaceId}
              accessibilityRole="menuitem"
              accessibilityState={{ checked: w.workspaceId === workspaceId }}
              onPress={() => {
                setWorkspaceId(w.workspaceId);
                setOpen(false);
              }}
              style={({ pressed }) => [row, { backgroundColor: pressed ? t.fill : "transparent" }]}
            >
              <Text tone="white" numberOfLines={1} style={{ flex: 1, fontSize: 14 }}>{w.name}</Text>
              {w.role === "editor" ? <Users size={14} color={t.slate} accessibilityLabel="Shared with you" /> : null}
              {w.workspaceId === workspaceId ? <Check size={16} color={t.pink} /> : null}
            </Pressable>
          ))}
          <View style={{ height: 1, marginVertical: 6, backgroundColor: t.lineSoft }} />
          {creating ? (
            <View style={{ gap: 8, padding: 6 }}>
              <TextInput
                autoFocus
                value={name}
                maxLength={60}
                onChangeText={setName}
                onSubmitEditing={() => name.trim() && void create()}
                placeholder="Workspace name"
                accessibilityLabel="Workspace name"
                placeholderTextColor={t.slate}
                selectionColor={t.pink}
                style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: t.line, backgroundColor: t.obsidian, paddingHorizontal: 12, paddingVertical: 8, color: t.white, fontFamily: fonts.regular, fontSize: 16 }}
              />
              {error ? <Text tone="danger" style={{ fontSize: 12 }}>{error}</Text> : null}
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Button title="Create" busy={busy} disabled={!name.trim()} onPress={() => void create()} style={{ flex: 1, minHeight: 36, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} />
                <Button title="Cancel" variant="ghost" onPress={() => (setCreating(false), setError(null))} style={{ minHeight: 36, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} />
              </View>
            </View>
          ) : canCreate ? (
            <Pressable accessibilityRole="menuitem" onPress={() => setCreating(true)} style={({ pressed }) => [row, { backgroundColor: pressed ? t.fill : "transparent" }]}>
              <Plus size={16} color={t.slate} />
              <Text tone="white" style={{ fontSize: 14 }}>Create workspace</Text>
            </Pressable>
          ) : (
            <Pressable accessibilityRole="menuitem" accessibilityHint={unlock ? `Creating workspaces is part of the ${unlock.name} plan` : undefined} onPress={() => (setOpen(false), onNavigate("/plans"))} style={({ pressed }) => [row, { backgroundColor: pressed ? t.fill : "transparent" }]}>
              <Lock size={16} color={t.slate} />
              <Text style={{ flex: 1, fontSize: 14 }}>Create workspace</Text>
              <View style={{ borderRadius: radius.full, backgroundColor: t.pinkTint, paddingHorizontal: 8, paddingVertical: 2 }}>
                <Text tone="pink" weight="600" style={{ fontSize: 10 }}>{(unlock?.shortName ?? unlock?.name ?? "").toUpperCase()}</Text>
              </View>
            </Pressable>
          )}
          {workspace ? (
            <Pressable accessibilityRole="menuitem" onPress={() => (setOpen(false), onNavigate({ pathname: "/workspaces", params: { id: workspace.workspaceId } }))} style={({ pressed }) => [row, { backgroundColor: pressed ? t.fill : "transparent" }]}>
              <Settings2 size={16} color={t.slate} />
              <Text tone="white" style={{ fontSize: 14 }}>{workspace.role === "owner" ? "Workspace settings & members" : "Members"}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** Sidebar content, shared by the phone drawer and the pinned tablet sidebar. */
function SidebarBody({ onClose, onNew, persistent }: { onClose: () => void; onNew: () => void; persistent?: boolean }) {
  const t = useTheme();
  const appCfg = useAppConfig();
  const insets = useSafeAreaInsets();
  const { me, projects, signOut } = useSession();
  const pathname = usePathname();
  const { id: currentProject } = useGlobalSearchParams<{ id?: string }>();
  const [recentOpen, setRecentOpen] = useState(true);
  const [query, setQuery] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string[]>([]);
  const [accountOpen, setAccountOpen] = useState(false);
  const inMore = ["/deployments", "/workspaces", "/support"].includes(pathname);
  const [moreOpen, setMoreOpen] = useState(inMore);
  // Open the list when you arrive on one of its pages, but let More always close it.
  const [seenPath, setSeenPath] = useState(pathname);
  if (seenPath !== pathname) {
    setSeenPath(pathname);
    if (inMore) setMoreOpen(true);
  }

  useEffect(() => {
    void AsyncStorage.getItem(PIN_KEY).then((v) => {
      try {
        setPinned(v ? (JSON.parse(v) as string[]) : []);
      } catch {
        setPinned([]);
      }
    });
  }, [me?.sub]);

  const togglePin = (id: string) =>
    setPinned((prev) => {
      const next = prev.includes(id) ? prev.filter((p) => p !== id) : [id, ...prev];
      void AsyncStorage.setItem(PIN_KEY, JSON.stringify(next));
      return next;
    });

  const recent = useMemo(() => {
    const q = (query ?? "").trim().toLowerCase();
    const list = q ? projects.filter((p) => p.name.toLowerCase().includes(q)) : projects;
    const ordered = [...list.filter((p) => pinned.includes(p.projectId)), ...list.filter((p) => !pinned.includes(p.projectId))];
    return q ? ordered : ordered.slice(0, 8);
  }, [projects, pinned, query]);

  if (!me) return null;
  const close = () => {
    setAccountOpen(false);
    onClose();
  };
  const go = (path: Parameters<typeof router.navigate>[0]) => {
    close();
    router.navigate(path);
  };
  const displayName = me.name || me.email.split("@")[0] || "";
  const plan = appCfg.plans[me.plan];

  return (
    <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: persistent ? insets.left : 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingTop: 12 }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Home" onPress={() => go("/")} style={{ padding: 6 }}>
          <LogoMark size={28} />
        </Pressable>
        <View style={{ flexDirection: "row" }}>
          <Pressable accessibilityRole="button" accessibilityLabel="Search projects" onPress={() => setQuery((q) => (q === null ? "" : null))} style={{ padding: 8 }}>
            <Search size={18} color={t.slate2} />
          </Pressable>
          {!persistent ? (
            <Pressable testID="menu-close" accessibilityRole="button" accessibilityLabel="Close menu" onPress={close} style={{ padding: 8 }}>
              <X size={18} color={t.slate2} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 12 }} keyboardShouldPersistTaps="handled">
        {query !== null ? (
          <TextInput
            autoFocus
            value={query}
            onChangeText={setQuery}
            placeholder="Search projects"
            placeholderTextColor={t.slate}
            selectionColor={t.pink}
            style={{ marginTop: 12, borderRadius: radius.lg, borderWidth: 1, borderColor: t.line, backgroundColor: t.obsidian, paddingHorizontal: 12, paddingVertical: 8, color: t.white, fontFamily: fonts.regular, fontSize: 15 }}
          />
        ) : null}
        <WorkspaceSwitcher onNavigate={go} />
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            close();
            onNew();
          }}
          style={({ pressed }) => ({ marginTop: 10, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderRadius: radius.lg, backgroundColor: t.invert, paddingVertical: 10, opacity: pressed ? 0.9 : 1 })}
        >
          <Plus size={16} color={t.onInvert} />
          <Text weight="500" style={{ color: t.onInvert, fontSize: 15 }}>New</Text>
        </Pressable>

        {/* Like Replit: the few pages people use every day, the rest under More. The logo goes Home. */}
        <View style={{ marginTop: 12, gap: 2 }}>
          <NavItem label="Import" icon={Download} active={pathname === "/import"} onPress={() => go("/import")} />
          <NavItem label="Library" icon={Library} active={pathname === "/projects"} onPress={() => go("/projects")} />
          <NavItem label="Integrations" icon={Layers} active={pathname === "/integrations"} onPress={() => go("/integrations")} />
          <NavItem label="More" icon={MoreHorizontal} onPress={() => setMoreOpen((v) => !v)} />
          {moreOpen ? (
            <View style={{ paddingLeft: 12, gap: 2 }}>
              <NavItem label="Deployments" icon={Rocket} active={pathname === "/deployments"} onPress={() => go("/deployments")} />
              <NavItem label="Workspaces" icon={Users} active={pathname === "/workspaces"} onPress={() => go("/workspaces")} />
              <NavItem label="Help & support" icon={LifeBuoy} active={pathname === "/support"} onPress={() => go("/support")} />
              <NavItem label="Join our community" icon={Sparkles} external onPress={() => (close(), void WebBrowser.openBrowserAsync(`${config.siteUrl}/community`))} />
            </View>
          ) : null}
        </View>

        <View style={{ marginTop: 20 }}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: recentOpen }} onPress={() => setRecentOpen((v) => !v)} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 6 }}>
            <Text tone="slate" weight="600" style={{ fontSize: 12, letterSpacing: 1.2, textTransform: "uppercase" }}>Recent projects</Text>
            <ChevronDown size={16} color={t.slate} style={{ transform: [{ rotate: recentOpen ? "0deg" : "-90deg" }] }} />
          </Pressable>
          {recentOpen ? (
            <View style={{ marginTop: 4, gap: 2 }}>
              {recent.length === 0 ? <Text tone="slate" style={{ paddingHorizontal: 12, paddingVertical: 8, fontSize: 14 }}>{query ? "No matching projects" : "No projects yet"}</Text> : null}
              {recent.map((p) => {
                const active = pathname.startsWith("/project/") && currentProject === p.projectId;
                const isPinned = pinned.includes(p.projectId);
                return (
                  <View key={p.projectId} style={{ flexDirection: "row", alignItems: "center", borderRadius: radius.lg, backgroundColor: active ? t.fillActive : "transparent" }}>
                    <Pressable accessibilityRole="button" onPress={() => go({ pathname: "/project/[id]", params: { id: p.projectId } })} style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 8 }}>
                      <View style={{ width: 32, height: 32, borderRadius: radius.lg, borderWidth: 1, borderColor: active ? `${t.pink}80` : t.line, backgroundColor: active ? t.pinkTint : t.fill, alignItems: "center", justifyContent: "center" }}>
                        <Text tone={active ? "pink" : "slate2"} weight="600" style={{ fontSize: 14 }}>{p.name.charAt(0).toUpperCase()}</Text>
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text tone={active ? "white" : "slate2"} weight={active ? "500" : "400"} numberOfLines={1} style={{ fontSize: 15 }}>{p.name}</Text>
                        <Text tone="slate" numberOfLines={1} style={{ fontSize: 12 }}>{p.publishedUrl ? "Live · " : ""}{timeAgo(p.updatedAt)}</Text>
                      </View>
                    </Pressable>
                    <Pressable accessibilityRole="button" accessibilityLabel={isPinned ? `Unpin ${p.name}` : `Pin ${p.name}`} onPress={() => togglePin(p.projectId)} style={{ padding: 10 }}>
                      {isPinned ? <PinOff size={16} color={t.slate} /> : <Pin size={16} color={t.slate} />}
                    </Pressable>
                  </View>
                );
              })}
              {projects.length > recent.length && !query ? (
                <Pressable accessibilityRole="button" onPress={() => go("/projects")} style={{ paddingHorizontal: 12, paddingVertical: 8 }}>
                  <Text tone="slate" style={{ fontSize: 14 }}>View all {projects.length} projects →</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>

      </ScrollView>

      <View style={{ borderTopWidth: 1, borderTopColor: t.lineSoft, padding: 12, gap: 8 }}>
        {accountOpen ? (
          <View accessibilityRole="menu" style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.charcoal2, padding: 6 }}>
            <View style={{ borderBottomWidth: 1, borderBottomColor: t.lineSoft, paddingHorizontal: 12, paddingTop: 6, paddingBottom: 10 }}>
              <Text tone="white" weight="500" numberOfLines={1} style={{ fontSize: 14 }}>{displayName}</Text>
              <Text tone="slate" numberOfLines={1} style={{ fontSize: 12 }}>{me.email}</Text>
            </View>
            <View style={{ paddingTop: 6 }}>
              <ThemeRow />
              <NavItem label="Log out" icon={LogOut} onPress={() => (close(), void signOut())} />
            </View>
          </View>
        ) : null}
        <Pressable
          accessibilityRole="button"
          onPress={() => go("/plans")}
          style={{ flexDirection: "row", alignItems: "center", gap: 12, borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.fill, paddingHorizontal: 12, paddingVertical: 10 }}
        >
          <View style={{ flex: 1 }}>
            <Text tone="white" weight="500" style={{ fontSize: 14 }}>{me.plan === "FREE" ? "Upgrade your plan" : "Manage your plan"}</Text>
            <Text tone="slate" style={{ fontSize: 12 }}>{me.plan === "FREE" ? "Unlock more credits" : `${formatUsd(me.balanceMicro)} credit left`}</Text>
          </View>
          <View style={{ width: 32, height: 32, borderRadius: radius.lg, backgroundColor: t.pink, alignItems: "center", justifyContent: "center" }}>
            <Sparkles size={16} color="#fff" />
          </View>
        </Pressable>
        <Pressable testID="account-menu" accessibilityRole="button" accessibilityState={{ expanded: accountOpen }} onPress={() => setAccountOpen((v) => !v)} style={{ flexDirection: "row", alignItems: "center", gap: 12, borderRadius: radius.lg, paddingHorizontal: 8, paddingVertical: 8 }}>
          <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: t.pink, alignItems: "center", justifyContent: "center" }}>
            <Text weight="600" style={{ color: "#fff", fontSize: 14 }}>{displayName.charAt(0).toUpperCase()}</Text>
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text tone="white" numberOfLines={1} style={{ fontSize: 15 }}>{displayName}</Text>
            <Text tone="slate" numberOfLines={1} style={{ fontSize: 12 }}>{me.username ? `@${me.username} · ` : ""}{plan?.name ?? me.plan} plan</Text>
          </View>
          <Pressable testID="menu-settings" accessibilityRole="button" accessibilityLabel="Settings" hitSlop={8} onPress={() => go("/settings")} style={{ padding: 6 }}>
            <Settings size={18} color={t.slate2} />
          </Pressable>
        </Pressable>
      </View>
    </View>
  );
}

function Drawer({ open, onClose, onNew }: { open: boolean; onClose: () => void; onNew: () => void }) {
  const t = useTheme();
  const { width } = useWindowDimensions();
  const { me } = useSession();
  const slide = useMemo(() => new Animated.Value(0), []);
  useEffect(() => {
    Animated.timing(slide, { toValue: open ? 1 : 0, duration: 200, useNativeDriver: true }).start();
  }, [open, slide]);
  if (!me) return null;
  const drawerWidth = Math.min(320, width * 0.86);
  return (
    <Modal visible={open} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <Animated.View style={{ position: "absolute", inset: 0, backgroundColor: t.scrim, opacity: slide }}>
        {/* Tap outside to close; hidden from screen readers (the ✕ button is the accessible close). */}
        <Pressable style={{ flex: 1 }} onPress={onClose} accessible={false} importantForAccessibility="no" />
      </Animated.View>
      <Animated.View
        accessibilityViewIsModal
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          left: 0,
          width: drawerWidth,
          backgroundColor: t.charcoal,
          borderRightWidth: 1,
          borderRightColor: t.lineSoft,
          transform: [{ translateX: slide.interpolate({ inputRange: [0, 1], outputRange: [-drawerWidth, 0] }) }],
        }}
      >
        <SidebarBody onClose={onClose} onNew={onNew} />
      </Animated.View>
    </Modal>
  );
}

export function ShellProvider({ children }: { children: ReactNode }) {
  const t = useTheme();
  const { status, me } = useSession();
  const { wide } = useDeviceLayout();
  const [menu, setMenu] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const persistent = wide && status === "signedIn" && Boolean(me);
  const value = useMemo(() => ({ openMenu: () => setMenu(true), openNewProject: () => setNewOpen(true), persistent }), [persistent]);
  const close = useCallback(() => setMenu(false), []);
  return (
    <Ctx.Provider value={value}>
      {persistent ? (
        <View style={{ flex: 1, flexDirection: "row", backgroundColor: t.obsidian }}>
          <View style={{ width: 288, backgroundColor: t.charcoal, borderRightWidth: 1, borderRightColor: t.lineSoft }}>
            <SidebarBody onClose={() => undefined} onNew={() => setNewOpen(true)} persistent />
          </View>
          <View style={{ flex: 1 }}>{children}</View>
        </View>
      ) : (
        <>
          {children}
          {/* Turning a tablet sideways and back: the drawer opened before stays closed. */}
          <Drawer open={menu && !persistent} onClose={close} onNew={() => setNewOpen(true)} />
        </>
      )}
      <NewProjectSheet open={newOpen} onClose={() => setNewOpen(false)} />
    </Ctx.Provider>
  );
}

/** The web's phone top bar: menu, Codaq mark, new project. With the sidebar pinned, only the offline banner. */
export function AppHeader() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { openMenu, openNewProject, persistent } = useShell();
  if (persistent)
    return (
      <View style={{ paddingTop: insets.top, backgroundColor: t.obsidian }}>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: 10 }}>
          <NotificationBell />
        </View>
        <OfflineBanner />
      </View>
    );
  return (
    <View style={{ paddingTop: insets.top, backgroundColor: t.obsidian, borderBottomWidth: 1, borderBottomColor: t.lineSoft }}>
      <View style={{ height: 56, flexDirection: "row", alignItems: "center", paddingHorizontal: 10 }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Open menu" onPress={openMenu} style={{ padding: 10 }}>
          <Menu size={20} color={t.slate2} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Home" onPress={() => router.navigate("/")} style={{ padding: 6 }}>
          <LogoMark size={26} />
        </Pressable>
        <View style={{ flex: 1 }} />
        <NotificationBell />
        <Pressable accessibilityRole="button" accessibilityLabel="New project" onPress={openNewProject} style={{ padding: 10 }}>
          <Plus size={20} color={t.slate2} />
        </Pressable>
      </View>
      <OfflineBanner />
    </View>
  );
}
