import { router, useLocalSearchParams } from "expo-router";
import { can, canAssign, INVITABLE_ROLES, ROLE_DESCRIPTIONS, ROLE_LABELS, usesSeat, type InvitableRole } from "@codaq/core";
import { Lock, Mail, Share2, Trash2, UserMinus } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { Pressable, Share, View } from "react-native";
import { Page, SectionLabel } from "@/components/page";
import { Alert, Button, Card, Input, Spinner, Text } from "@/components/ui";
import { workspacesApi, type WorkspaceMembers } from "@/lib/api";
import { firstPlanWith, useAppConfig } from "@/lib/app-config";
import { userMessage } from "@/lib/errors";
import { PERSONAL, useMe, useSession } from "@/lib/session";
import { radius, useTheme } from "@/lib/theme";
import { timeAgo } from "@/lib/time";
import { showDialog } from "@/components/dialog";

/** Port of apps/web/src/app/(app)/workspaces/page.tsx: name, members, invites, delete. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function WorkspaceScreen() {
  const { id = "" } = useLocalSearchParams<{ id?: string }>();
  // The menu opens /workspaces with no id: show the list instead of asking the API for workspace "".
  return id ? <WorkspaceDetail key={id} id={id} /> : <WorkspaceList />;
}

/** Every workspace the account can use: personal, created and shared. Creating needs a paid plan. */
function WorkspaceList() {
  const t = useTheme();
  const me = useMe();
  const cfg = useAppConfig();
  const { workspaces, workspaceId, setWorkspaceId, refreshWorkspaces } = useSession();
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canCreate = (me.limits?.extraWorkspaces ?? 0) > 0;
  const unlock = firstPlanWith(cfg, (l) => l.extraWorkspaces > 0);
  const rows = [{ workspaceId: PERSONAL, name: "Personal workspace", role: "owner" as const, ownerName: undefined as string | undefined }, ...workspaces];
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const { workspace } = await workspacesApi.create(name.trim());
      await refreshWorkspaces();
      setWorkspaceId(workspace.workspaceId);
      router.replace({ pathname: "/workspaces", params: { id: workspace.workspaceId } });
    } catch (e) {
      setError(userMessage(e));
      setBusy(false);
    }
  };

  return (
    <Page title="Workspaces" subtitle="Group projects and build them with other people." onRefresh={refreshWorkspaces}>
      {error ? <Alert>{error}</Alert> : null}
      <Card style={{ paddingHorizontal: 16, paddingVertical: 4 }}>
        {rows.map((w, i) => (
          <View key={w.workspaceId} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderTopColor: t.lineSoft }}>
            <View style={{ width: 34, height: 34, borderRadius: radius.lg, backgroundColor: t.fill, alignItems: "center", justifyContent: "center" }}>
              <Text tone="white" weight="600" style={{ fontSize: 14 }}>{w.name.charAt(0).toUpperCase()}</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text tone="white" numberOfLines={1} style={{ fontSize: 14 }}>{w.name}{w.workspaceId === workspaceId ? " · Current" : ""}</Text>
              <Text tone="slate" style={{ fontSize: 12 }}>{w.workspaceId === PERSONAL ? "Only you" : w.role === "owner" ? "Owned by you" : `${ROLE_LABELS[w.role]} · shared${w.ownerName ? ` by ${w.ownerName}` : ""}`}</Text>
            </View>
            {w.workspaceId !== PERSONAL ? (
              <Button title="Members" variant="ghost" style={{ minHeight: 34, paddingHorizontal: 10, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} onPress={() => router.push({ pathname: "/workspaces", params: { id: w.workspaceId } })} />
            ) : null}
            <Button title="Open" variant="outline" style={{ minHeight: 34, paddingHorizontal: 12, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} onPress={() => (setWorkspaceId(w.workspaceId), router.push("/projects"))} />
          </View>
        ))}
      </Card>
      {canCreate ? (
        creating ? (
          <Card style={{ padding: 16, gap: 12 }}>
            <Input autoFocus value={name} onChangeText={setName} maxLength={60} placeholder="Workspace name" accessibilityLabel="Workspace name" />
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Button title="Create" busy={busy} disabled={busy || !name.trim()} onPress={() => void create()} />
              <Button title="Cancel" variant="ghost" onPress={() => setCreating(false)} />
            </View>
          </Card>
        ) : (
          <Button title="Create workspace" variant="outline" onPress={() => setCreating(true)} style={{ alignSelf: "flex-start" }} />
        )
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, borderRadius: radius.xl, borderWidth: 1, borderStyle: "dashed", borderColor: t.line, padding: 14 }}>
          <Lock size={16} color={t.slate} />
          <Text style={{ flex: 1, fontSize: 14 }}>{unlock ? `Creating more workspaces is part of the ${unlock.name} plan and higher.` : "Creating more workspaces isn't included in your plan."}</Text>
          <Button title="See plans" variant="outline" onPress={() => router.push("/plans")} style={{ minHeight: 34, paddingHorizontal: 12, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} />
        </View>
      )}
    </Page>
  );
}

function WorkspaceDetail({ id }: { id: string }) {
  const t = useTheme();
  const me = useMe();
  const cfg = useAppConfig();
  const { refreshWorkspaces, setWorkspaceId, refreshProjects } = useSession();
  const [data, setData] = useState<WorkspaceMembers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<InvitableRole>("developer");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; link?: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await workspacesApi.members(id);
      setData(d);
      setName(d.workspace.name);
      setError(null);
    } catch (e) {
      setError(userMessage(e));
    }
  }, [id]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is only set after the request resolves
    void load();
  }, [load]);

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const leaveTo = async (path: "/" | "/projects") => {
    await refreshWorkspaces().catch(() => undefined);
    await refreshProjects().catch(() => undefined);
    setWorkspaceId(PERSONAL);
    router.replace(path);
  };

  if (!data)
    return (
      <Page title="Workspace">
        {error ? (
          <View style={{ gap: 12 }}>
            <Alert>{error}</Alert>
            <Button title="Try again" variant="outline" onPress={() => void load()} style={{ alignSelf: "flex-start" }} />
          </View>
        ) : (
          <View style={{ paddingVertical: 48, alignItems: "center" }}>
            <Spinner />
          </View>
        )}
      </Page>
    );

  const myRole = data.workspace.role;
  const owner = myRole === "owner";
  const manage = can(myRole, "members");
  const limit = data.limits?.seats ?? (owner ? (me.limits?.membersPerWorkspace ?? 0) : 0);
  const seatsUsed = data.members.filter((m) => usesSeat(m.role)).length + data.invites.filter((i) => usesSeat(i.role)).length;
  const emailOk = EMAIL.test(email.trim());
  // Only the owner hands out the admin role.
  const assignable = INVITABLE_ROLES.filter((r) => canAssign(myRole, r));
  const changeRole = (m: WorkspaceMembers["members"][number]) =>
    showDialog(`Role for ${m.email}`, assignable.map((r) => `${ROLE_LABELS[r]}: ${ROLE_DESCRIPTIONS[r]}`).join("\n\n"), [
      ...assignable.filter((r) => r !== m.role).map((r) => ({ text: ROLE_LABELS[r], onPress: () => void act(`role-${m.sub}`, async () => (await workspacesApi.setRole(id, m.sub, r), await load())) })),
      { text: "Cancel", style: "cancel" as const },
    ]);

  return (
    <Page title={data.workspace.name} subtitle={owner ? "Your workspace." : `Shared with you as ${ROLE_LABELS[myRole]}. ${ROLE_DESCRIPTIONS[myRole]}`} onRefresh={load}>
      {error ? <Alert>{error}</Alert> : null}

      {can(myRole, "settings") ? (
        <Card style={{ padding: 20, gap: 12 }}>
          <Text tone="white" weight="600" style={{ fontSize: 16 }}>Name</Text>
          <Input value={name} onChangeText={setName} maxLength={60} accessibilityLabel="Workspace name" />
          <Button
            title="Save"
            variant="outline"
            busy={busy === "rename"}
            disabled={busy !== null || !name.trim() || name.trim() === data.workspace.name}
            onPress={() => void act("rename", async () => (await workspacesApi.rename(id, name.trim()), await refreshWorkspaces(), await load()))}
            style={{ alignSelf: "flex-start" }}
          />
        </Card>
      ) : null}

      <Card style={{ padding: 20, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 8 }}>
          <Text tone="white" weight="600" style={{ fontSize: 16 }}>Members</Text>
          {manage && limit > 0 ? <Text tone="slate" style={{ fontSize: 12 }}>{seatsUsed} of {limit} seats · viewers free</Text> : null}
        </View>
        {data.members.map((m, i) => {
          const self = m.sub === me.sub;
          const editable = manage && !self && m.role !== "owner" && canAssign(myRole, m.role);
          return (
          <View key={m.sub} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderTopColor: t.lineSoft }}>
            <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: t.fill, alignItems: "center", justifyContent: "center" }}>
              <Text tone="white" weight="600" style={{ fontSize: 14 }}>{m.email.charAt(0).toUpperCase()}</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text tone="white" numberOfLines={1} style={{ fontSize: 14 }}>{m.email}{m.sub === me.sub ? " (you)" : ""}</Text>
              <Text tone="slate" style={{ fontSize: 12 }}>{ROLE_LABELS[m.role]} · joined {timeAgo(m.joinedAt)}</Text>
            </View>
            {editable ? (
              <Button title="Role" variant="outline" disabled={busy !== null} busy={busy === `role-${m.sub}`} accessibilityLabel={`Change role for ${m.email}`} style={{ minHeight: 34, paddingHorizontal: 10, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} onPress={() => changeRole(m)} />
            ) : null}
            {m.role !== "owner" && (editable || self) ? (
              <Button
                title={m.sub === me.sub ? "Leave" : "Remove"}
                variant="ghost"
                icon={<UserMinus size={14} color={t.slate2} />}
                disabled={busy !== null}
                style={{ minHeight: 34, paddingHorizontal: 10, paddingVertical: 6 }}
                textStyle={{ fontSize: 12 }}
                onPress={() =>
                  showDialog(m.sub === me.sub ? "Leave this workspace?" : `Remove ${m.email}?`, m.sub === me.sub ? "You'll lose access to its projects." : "They lose access to this workspace's projects.", [
                    { text: "Cancel", style: "cancel" },
                    {
                      text: m.sub === me.sub ? "Leave" : "Remove",
                      style: "destructive",
                      onPress: () => void act(m.sub, async () => (await workspacesApi.removeMember(id, m.sub), m.sub === me.sub ? await leaveTo("/") : await load())),
                    },
                  ])
                }
              />
            ) : null}
          </View>
          );
        })}
        {data.invites.map((inv) => (
          <View key={inv.inviteId} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderTopWidth: 1, borderTopColor: t.lineSoft }}>
            <View style={{ width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderStyle: "dashed", borderColor: t.line, alignItems: "center", justifyContent: "center" }}>
              <Mail size={16} color={t.slate} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ fontSize: 14 }}>{inv.email}</Text>
              <Text tone="slate" style={{ fontSize: 12 }}>Invited as {ROLE_LABELS[inv.role]} · expires {new Date(inv.expiresAt).toLocaleDateString()}</Text>
            </View>
            {canAssign(myRole, inv.role) ? (
              <Button title="Withdraw" variant="ghost" disabled={busy !== null} style={{ minHeight: 34, paddingHorizontal: 10, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} onPress={() => void act(inv.inviteId, async () => (await workspacesApi.revokeInvite(id, inv.inviteId), await load()))} />
            ) : null}
          </View>
        ))}

        {manage ? (
          limit > 0 ? (
            <View style={{ marginTop: 12, gap: 12, borderTopWidth: 1, borderTopColor: t.lineSoft, paddingTop: 16 }}>
              <Input
                label="Invite by email"
                placeholder="teammate@company.com"
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                value={email}
                onChangeText={setEmail}
              />
              <View accessibilityRole="radiogroup" accessibilityLabel="Role" style={{ gap: 8 }}>
                <Text tone="slate2" style={{ fontSize: 13 }}>Role</Text>
                {assignable.map((r) => (
                  <Pressable
                    key={r}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: inviteRole === r }}
                    onPress={() => setInviteRole(r)}
                    style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: inviteRole === r ? t.pink : t.line, backgroundColor: inviteRole === r ? t.pinkTint : "transparent", padding: 12, gap: 2 }}
                  >
                    <Text tone="white" weight="600" style={{ fontSize: 14 }}>{ROLE_LABELS[r]}{usesSeat(r) ? "" : " · free"}</Text>
                    <Text tone="slate" style={{ fontSize: 12 }}>{ROLE_DESCRIPTIONS[r]}</Text>
                  </Pressable>
                ))}
                <Text tone="slate" style={{ fontSize: 12 }}>Everyone uses their own credits for AI work. Your plan, payments and account settings stay yours.</Text>
              </View>
              <Button
                title="Send invitation"
                busy={busy === "invite"}
                disabled={busy !== null || !emailOk}
                style={{ alignSelf: "flex-start" }}
                onPress={() =>
                  void act("invite", async () => {
                    const to = email.trim();
                    const r = await workspacesApi.invite(id, to, inviteRole);
                    setNotice(r.emailed ? { text: `Invitation sent to ${to} as ${ROLE_LABELS[r.role]}.` } : { text: `Invitation created. Email isn't set up yet, so send ${to} this link:`, link: r.link });
                    setEmail("");
                    await load();
                  })
                }
              />
              {notice ? (
                <View style={{ gap: 8, borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.obsidian, padding: 12 }}>
                  <Text style={{ fontSize: 14 }}>{notice.text}</Text>
                  {notice.link ? (
                    <Pressable accessibilityRole="button" accessibilityLabel="Share invitation link" onPress={() => void Share.share({ message: notice.link! })} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Text mono numberOfLines={1} style={{ flex: 1, fontSize: 12 }}>{notice.link}</Text>
                      <Share2 size={16} color={t.slate2} />
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : (
            <View style={{ marginTop: 12, flexDirection: "row", alignItems: "center", gap: 12, borderRadius: radius.xl, borderWidth: 1, borderStyle: "dashed", borderColor: t.line, padding: 14 }}>
              <Lock size={16} color={t.slate} />
              <Text style={{ flex: 1, fontSize: 14 }}>{(() => { const p = firstPlanWith(cfg, (l) => l.membersPerWorkspace > 0); return p ? `Inviting people is part of the ${p.name} plan and higher.` : "Inviting people isn't included in your plan."; })()}</Text>
              <Button title="See plans" variant="outline" onPress={() => router.push("/plans")} style={{ minHeight: 34, paddingHorizontal: 12, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} />
            </View>
          )
        ) : null}
      </Card>

      {owner ? (
        <View style={{ gap: 8, borderRadius: radius["2xl"], borderWidth: 1, borderColor: `${t.danger}66`, padding: 20 }}>
          <SectionLabel style={{ marginTop: 0, color: t.dangerText, textTransform: "none", letterSpacing: 0, fontSize: 16 }}>Delete workspace</SectionLabel>
          <Text tone="slate" style={{ fontSize: 14 }}>Its projects move back to your personal workspace. Collaborators lose access.</Text>
          <Button
            title="Delete workspace"
            variant="outline"
            icon={<Trash2 size={16} color={t.dangerText} />}
            textStyle={{ color: t.dangerText }}
            style={{ alignSelf: "flex-start", marginTop: 4, borderColor: `${t.danger}80` }}
            disabled={busy !== null}
            busy={busy === "delete"}
            onPress={() =>
              showDialog(`Delete ${data.workspace.name}?`, "Its projects move back to your personal workspace. Collaborators lose access.", [
                { text: "Cancel", style: "cancel" },
                { text: "Delete", style: "destructive", onPress: () => void act("delete", async () => (await workspacesApi.remove(id), await leaveTo("/projects"))) },
              ])
            }
          />
        </View>
      ) : null}
    </Page>
  );
}
