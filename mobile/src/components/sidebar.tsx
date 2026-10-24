import { router, usePathname, useGlobalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { ChevronDown, Download, FileText, Home, Layers, LifeBuoy, Library, LogOut, Menu, Monitor, Moon, Pin, PinOff, Plus, Rocket, Search, Settings, Sparkles, Sun, X } from "lucide-react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Animated, Modal, Pressable, ScrollView, TextInput, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatUsd, PLANS } from "@codaq/core";
import { config } from "@/lib/config";
import { useSession } from "@/lib/session";
import { fonts, radius, useTheme, useThemeChoice, type ThemeChoice } from "@/lib/theme";
import { timeAgo } from "@/lib/time";
import { LogoMark } from "./logo";
import { NewProjectSheet } from "./new-project";
import { Text } from "./ui";

/**
 * Port of apps/web/src/components/app/sidebar.tsx as the phone drawer it becomes on the web:
 * search, workspace, New project, Home / Library, recent projects (pinnable), help links,
 * "Manage your plan" and the account menu (Settings, theme, log out). Web-only destinations
 * (Import, Deployments, Integrations, Documentation) open the web app.
 */
interface ShellValue {
  openMenu: () => void;
  openNewProject: () => void;
}
const Ctx = createContext<ShellValue>({ openMenu: () => undefined, openNewProject: () => undefined });
export const useShell = () => useContext(Ctx);

const PIN_KEY = "codaq:pinned-projects";
const openWeb = (path: string) => void WebBrowser.openBrowserAsync(`${config.siteUrl}${path}`);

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

function Drawer({ open, onClose: close, onNew }: { open: boolean; onClose: () => void; onNew: () => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { me, projects, signOut } = useSession();
  const pathname = usePathname();
  const { id: currentProject } = useGlobalSearchParams<{ id?: string }>();
  const [recentOpen, setRecentOpen] = useState(true);
  const [query, setQuery] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string[]>([]);
  const [accountOpen, setAccountOpen] = useState(false);
  const slide = useMemo(() => new Animated.Value(0), []);

  useEffect(() => {
    void AsyncStorage.getItem(PIN_KEY).then((v) => v && setPinned(JSON.parse(v) as string[]));
  }, []);
  useEffect(() => {
    Animated.timing(slide, { toValue: open ? 1 : 0, duration: 200, useNativeDriver: true }).start();
  }, [open, slide]);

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
  const onClose = () => {
    setAccountOpen(false);
    close();
  };
  const go = (path: Parameters<typeof router.navigate>[0]) => {
    onClose();
    router.navigate(path);
  };
  const displayName = me.name || me.email.split("@")[0] || "";
  const drawerWidth = Math.min(320, width * 0.86);
  const plan = (PLANS as Record<string, { name: string } | undefined>)[me.plan];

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
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          transform: [{ translateX: slide.interpolate({ inputRange: [0, 1], outputRange: [-drawerWidth, 0] }) }],
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingTop: 12 }}>
          <View style={{ padding: 6 }}>
            <LogoMark size={28} />
          </View>
          <View style={{ flexDirection: "row" }}>
            <Pressable accessibilityRole="button" accessibilityLabel="Search projects" onPress={() => setQuery((q) => (q === null ? "" : null))} style={{ padding: 8 }}>
              <Search size={18} color={t.slate2} />
            </Pressable>
            <Pressable testID="menu-close" accessibilityRole="button" accessibilityLabel="Close menu" onPress={onClose} style={{ padding: 8 }}>
              <X size={18} color={t.slate2} />
            </Pressable>
          </View>
        </View>

        <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 12 }}>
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
          {/* Workspace (personal; team workspaces are managed on the web). */}
          <View style={{ marginTop: 12, flexDirection: "row", alignItems: "center", gap: 10, borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.fill, paddingHorizontal: 8, paddingVertical: 8 }}>
            <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: t.pink, alignItems: "center", justifyContent: "center" }}>
              <Text weight="600" style={{ color: "#fff", fontSize: 13 }}>{displayName.charAt(0).toUpperCase()}</Text>
            </View>
            <Text tone="white" weight="500" style={{ fontSize: 15, flex: 1 }}>Personal workspace</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              onClose();
              onNew();
            }}
            style={({ pressed }) => ({ marginTop: 10, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderRadius: radius.lg, backgroundColor: t.invert, paddingVertical: 10, opacity: pressed ? 0.9 : 1 })}
          >
            <Plus size={16} color={t.onInvert} />
            <Text weight="500" style={{ color: t.onInvert, fontSize: 15 }}>New project</Text>
          </Pressable>

          <View style={{ marginTop: 12, gap: 2 }}>
            <NavItem label="Home" icon={Home} active={pathname === "/"} onPress={() => go("/")} />
            <NavItem label="Library" icon={Library} active={pathname === "/projects"} onPress={() => go("/projects")} />
            <NavItem label="Import" icon={Download} external onPress={() => openWeb("/import")} />
            <NavItem label="Deployments" icon={Rocket} external onPress={() => openWeb("/deployments")} />
            <NavItem label="Integrations" icon={Layers} external onPress={() => openWeb("/integrations")} />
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

          <View style={{ marginTop: 20, borderTopWidth: 1, borderTopColor: t.lineSoft, paddingTop: 12, gap: 2 }}>
            <NavItem label="Help & support" icon={LifeBuoy} external onPress={() => openWeb("/support")} />
            <NavItem label="Documentation" icon={FileText} external onPress={() => openWeb("/docs")} />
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
                <NavItem label="Settings" icon={Settings} onPress={() => go("/settings")} />
                <ThemeRow />
                <NavItem label="Log out" icon={LogOut} onPress={() => (onClose(), void signOut())} />
              </View>
            </View>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={() => go("/settings/billing")}
            style={{ flexDirection: "row", alignItems: "center", gap: 12, borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.fill, paddingHorizontal: 12, paddingVertical: 10 }}
          >
            <View style={{ flex: 1 }}>
              <Text tone="white" weight="500" style={{ fontSize: 14 }}>{me.plan === "FREE" ? "Your plan" : "Manage your plan"}</Text>
              <Text tone="slate" style={{ fontSize: 12 }}>{formatUsd(me.balanceMicro)} credit left</Text>
            </View>
            <View style={{ width: 32, height: 32, borderRadius: radius.lg, backgroundColor: t.pink, alignItems: "center", justifyContent: "center" }}>
              <Sparkles size={16} color="#fff" />
            </View>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: accountOpen }} onPress={() => setAccountOpen((v) => !v)} style={{ flexDirection: "row", alignItems: "center", gap: 12, borderRadius: radius.lg, paddingHorizontal: 8, paddingVertical: 8 }}>
            <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: t.pink, alignItems: "center", justifyContent: "center" }}>
              <Text weight="600" style={{ color: "#fff", fontSize: 14 }}>{displayName.charAt(0).toUpperCase()}</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text tone="white" numberOfLines={1} style={{ fontSize: 15 }}>{displayName}</Text>
              <Text tone="slate" numberOfLines={1} style={{ fontSize: 12 }}>{me.username ? `@${me.username} · ` : ""}{plan?.name ?? me.plan} plan</Text>
            </View>
            <ChevronDown size={16} color={t.slate} style={{ transform: [{ rotate: accountOpen ? "0deg" : "180deg" }] }} />
          </Pressable>
        </View>
      </Animated.View>
    </Modal>
  );
}

export function ShellProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const value = useMemo(() => ({ openMenu: () => setMenu(true), openNewProject: () => setNewOpen(true) }), []);
  const close = useCallback(() => setMenu(false), []);
  return (
    <Ctx.Provider value={value}>
      {children}
      <Drawer open={menu} onClose={close} onNew={() => setNewOpen(true)} />
      <NewProjectSheet open={newOpen} onClose={() => setNewOpen(false)} />
    </Ctx.Provider>
  );
}

/** The web's phone top bar: menu, Codaq mark, new project. */
export function AppHeader() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { openMenu, openNewProject } = useShell();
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
        <Pressable accessibilityRole="button" accessibilityLabel="New project" onPress={openNewProject} style={{ padding: 10 }}>
          <Plus size={20} color={t.slate2} />
        </Pressable>
      </View>
    </View>
  );
}
