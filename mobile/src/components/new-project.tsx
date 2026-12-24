import { router } from "expo-router";
import { X } from "lucide-react-native";
import { useState } from "react";
import { KeyboardAvoidingView, Modal, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { projectsApi } from "@/lib/api";
import { userMessage } from "@/lib/errors";
import { useSession } from "@/lib/session";
import { radius, useTheme } from "@/lib/theme";
import { Alert, Input, SubmitButton, Text } from "./ui";

/** Port of the web's NewProjectDialog (bottom sheet on phones). */
export function NewProjectSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { refreshProjects, workspace, workspaceId } = useSession();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const { project } = await projectsApi.create(name.trim(), undefined, workspace?.role === "owner" ? workspaceId : undefined);
      await refreshProjects();
      setName("");
      onClose();
      router.push({ pathname: "/project/[id]", params: { id: project.projectId } });
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={{ flex: 1, backgroundColor: t.scrim }} onPress={onClose} accessibilityLabel="Close" />
      <KeyboardAvoidingView behavior="padding">
        <View accessibilityViewIsModal style={{ backgroundColor: t.charcoal, borderTopLeftRadius: radius["2xl"], borderTopRightRadius: radius["2xl"], borderWidth: 1, borderColor: t.line, padding: 24, paddingBottom: 24 + insets.bottom }}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={{ position: "absolute", top: 12, right: 12, padding: 6 }}>
            <X size={16} color={t.slate2} />
          </Pressable>
          <Text tone="white" weight="600" accessibilityRole="header" style={{ fontSize: 18 }}>New project</Text>
          <Text tone="slate" style={{ marginTop: 4, fontSize: 14 }}>{workspace?.role === "owner" ? `In ${workspace.name}. ` : ""}Start empty, then describe what to build.</Text>
          <View style={{ marginTop: 20, gap: 16 }}>
            {error ? <Alert>{error}</Alert> : null}
            <Input label="Project name" value={name} onChangeText={setName} maxLength={80} autoFocus onSubmitEditing={() => name.trim() && void create()} returnKeyType="done" />
            <SubmitButton title="Create project" busy={busy} disabled={!name.trim()} onPress={() => void create()} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
