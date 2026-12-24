import { Circle, CircleCheck, FileText, ListChecks, Play, PlayCircle } from "lucide-react-native";
import { Pressable, View } from "react-native";
import { runAllTasksPrompt, runTaskPrompt, type SpecSummary } from "@codaq/core";
import { radius, useTheme } from "@/lib/theme";
import { Button, Text } from "./ui";

/** The spec a Spec-mode reply wrote (like the web's SpecCard): its files and tasks, run one by one or all. */
export function SpecCard({ spec, onOpenFile, onRun, onEdit }: { spec: SpecSummary; onOpenFile: (path: string) => void; onRun?: (prompt: string) => void; onEdit?: () => void }) {
  const t = useTheme();
  const left = spec.total - spec.done;
  return (
    <View testID="spec-card" style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.fill, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.lineSoft }}>
        <ListChecks size={14} color={t.pink} />
        <Text tone="slate2" weight="500" style={{ fontSize: 12, flex: 1 }} numberOfLines={1}>Spec · {spec.name}</Text>
        <Text tone="slate" style={{ fontSize: 11 }}>{spec.total ? `${spec.done}/${spec.total} tasks done` : "No tasks yet"}</Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 14, paddingTop: 10 }}>
        {(
          [
            ["requirements.md", "Requirements", spec.hasRequirements],
            ["design.md", "Design", spec.hasDesign],
            ["tasks.md", "Tasks", spec.hasTasks],
          ] as const
        ).map(([file, label, has]) => (
          <Pressable key={file} accessibilityRole="button" accessibilityLabel={`Open ${label}`} disabled={!has} onPress={() => onOpenFile(`${spec.dir}${file}`)} style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 6, borderRadius: radius.lg, borderWidth: 1, borderColor: t.line, paddingHorizontal: 10, paddingVertical: 6, opacity: has ? 1 : 0.4, backgroundColor: pressed ? t.fill : "transparent" })}>
            <FileText size={14} color={t.slate2} />
            <Text tone="white" style={{ fontSize: 12 }}>{label}</Text>
          </Pressable>
        ))}
      </View>
      {spec.tasks.length ? (
        <View style={{ gap: 6, paddingHorizontal: 14, paddingVertical: 10 }}>
          {spec.tasks.slice(0, 12).map((task) => (
            <View key={task.id} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingLeft: task.sub ? 18 : 0 }}>
              {task.done ? <CircleCheck size={14} color={t.success} style={{ marginTop: 2 }} /> : <Circle size={14} color={t.slate} style={{ marginTop: 2 }} />}
              <Text tone={task.done ? "slate" : "white"} style={{ fontSize: 13.5, flex: 1, lineHeight: 19 }}>
                {task.id}. {task.title}
              </Text>
            </View>
          ))}
          {spec.tasks.length > 12 ? <Text tone="slate" style={{ fontSize: 12, paddingLeft: 22 }}>… {spec.tasks.length - 12} more in tasks.md</Text> : null}
        </View>
      ) : null}
      {onRun || onEdit ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 14, paddingBottom: 12, paddingTop: 4 }}>
          {onRun && spec.next ? <Button testID="spec-run-next" title={`Run task ${spec.next.id}`} icon={<Play size={14} color="#fff" />} onPress={() => onRun(runTaskPrompt(spec.name, spec.next!))} style={{ minHeight: 36, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} /> : null}
          {onRun && left > 1 ? <Button title={`Run all ${left}`} variant="outline" icon={<PlayCircle size={14} color={t.white} />} onPress={() => onRun(runAllTasksPrompt(spec.name))} style={{ minHeight: 36, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} /> : null}
          {onEdit ? <Button title="Change the spec" variant="outline" onPress={onEdit} style={{ minHeight: 36, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} /> : null}
          {spec.total > 0 && left === 0 ? <Text tone="success" style={{ fontSize: 12, alignSelf: "center" }}>All tasks done</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

/** Above the message box while a spec has open tasks: the next task, one tap away. */
export function SpecBar({ spec, onRun, onOpen }: { spec: SpecSummary; onRun?: (prompt: string) => void; onOpen: () => void }) {
  const t = useTheme();
  if (!spec.next) return null;
  return (
    <View testID="spec-bar" style={{ marginHorizontal: 12, marginTop: 8, flexDirection: "row", alignItems: "center", gap: 8, borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.fill, paddingHorizontal: 12, paddingVertical: 8 }}>
      <Pressable accessibilityRole="button" accessibilityLabel="Open the spec's tasks" onPress={onOpen} style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }}>
        <ListChecks size={14} color={t.pink} />
        <Text tone="white" style={{ fontSize: 12, flex: 1 }} numberOfLines={1}>
          {spec.name} · next: {spec.next.id}. {spec.next.title}
        </Text>
        <Text tone="slate" style={{ fontSize: 12 }}>{spec.done}/{spec.total}</Text>
      </Pressable>
      {onRun ? (
        <Pressable testID="spec-bar-run" accessibilityRole="button" accessibilityLabel={`Run task ${spec.next.id}`} onPress={() => onRun(runTaskPrompt(spec.name, spec.next!))} style={{ borderRadius: radius.full, backgroundColor: t.pink, paddingHorizontal: 10, paddingVertical: 4 }}>
          <Text tone="white" weight="600" style={{ fontSize: 12, color: "#fff" }}>Run</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
