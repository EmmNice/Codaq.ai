/**
 * The task timeline (same data and grouping as the web app, @codaq/core timeline): the
 * agent's short narration, then one closed line per stretch of work. Tap a line for the reasoning and
 * the steps; tap a step to see what it did (the code it wrote, the diff,
 * the command and its output, what a check found).
 */
import { groupTimeline, workTitle, type TimelineBlock, type TimelineItem, type ToolDetail } from "@codaq/core";
import { Check, ChevronRight, FilePen, FilePlus2, FileSearch, Globe, Hammer, Image as ImageIcon, Search, ShieldAlert, SquareTerminal, X } from "lucide-react-native";
import { useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { useTheme } from "@/lib/theme";
import { Markdown } from "./markdown";
import { Text } from "./ui";

const VIOLET = "#a78bfa";

export function Timeline({ items, live, clean }: { items: TimelineItem[]; live?: boolean; clean?: boolean }) {
  const blocks = groupTimeline(items);
  if (!blocks.length) return null;
  return (
    <View testID="timeline" style={{ gap: 10 }}>
      {blocks.map((b, i) =>
        b.type === "say" ? (
          <View key={b.id} collapsable={false}>
            <Markdown text={b.text} size={14.5} />
          </View>
        ) : (
          <WorkCard key={b.id} block={b} live={Boolean(live) && i === blocks.length - 1} clean={clean} />
        ),
      )}
    </View>
  );
}

function WorkCard({ block, live, clean }: { block: Extract<TimelineBlock, { type: "work" }>; live: boolean; clean?: boolean }) {
  const t = useTheme();
  // Closed by default: one line says what is happening; the steps are a tap away.
  const [open, setOpen] = useState(false);
  const label = live ? `${block.current ?? "Thinking"}…` : block.lead || "Work completed";
  return (
    <View testID="tools-card" style={{ gap: 4 }}>
      {live && block.lead ? <Text tone="white" style={{ fontSize: 14.5, lineHeight: 21 }}>{block.lead}</Text> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${workTitle(block)}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        hitSlop={8}
        style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 }}
      >
        {live ? <ActivityIndicator size="small" color={t.slate2} style={{ width: 14, height: 14, transform: [{ scale: 0.7 }] }} /> : <Check size={14} color={t.slate} />}
        <Text numberOfLines={1} tone="slate2" style={{ fontSize: 13, flex: 1 }}>{label}</Text>
        <Text tone="slate" style={{ fontSize: 12 }}>{workTitle(block)}</Text>
        <ChevronRight size={14} color={t.slate} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} />
      </Pressable>
      {open ? (
        <View style={{ borderLeftWidth: 1, borderLeftColor: t.line, marginLeft: 6, paddingLeft: 12, gap: 2 }}>
          {block.items.map((it) =>
            it.kind === "think" ? (
              <Text key={it.id} selectable tone="slate" style={{ fontSize: 12.5, lineHeight: 18, paddingVertical: 4 }}>{it.text}</Text>
            ) : it.kind === "tool" ? (
              <ToolRow key={it.id} item={it} clean={clean} />
            ) : (
              <View key={it.id} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2 }}>
                {it.ok === false ? <ShieldAlert size={14} color={t.warning} /> : <Check size={14} color={t.success} />}
                <Text tone="slate" style={{ fontSize: 12.5, flex: 1 }}>{it.text}</Text>
              </View>
            ),
          )}
        </View>
      ) : null}
    </View>
  );
}

const ICONS: Record<string, typeof Check> = {
  write_file: FilePlus2,
  edit_file: FilePen,
  rename_file: FilePen,
  delete_file: FilePen,
  read_file: FileSearch,
  list_files: FileSearch,
  search_files: Search,
  run_command: SquareTerminal,
  start_server: SquareTerminal,
  server_logs: SquareTerminal,
  http_request: Globe,
  check_build: Hammer,
  check_in_browser: Globe,
  look_at_page: Globe,
  find_images: ImageIcon,
  generate_image: ImageIcon,
  create_graphic: ImageIcon,
  edit_image: ImageIcon,
  create_logo: ImageIcon,
};

function ToolRow({ item, clean }: { item: Extract<TimelineItem, { kind: "tool" }>; clean?: boolean }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const Icon = ICONS[item.tool] ?? SquareTerminal;
  // Clean view (what a non-technical person sees): the plain step label only, never the raw
  // command, terminal output, diff or code behind it.
  const can = Boolean(item.detail) && !clean;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={item.label}
        accessibilityState={can ? { expanded: open } : { disabled: true }}
        disabled={!can}
        onPress={() => setOpen((v) => !v)}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 6, borderRadius: 6, backgroundColor: pressed ? t.fillActive : "transparent" })}
      >
        {item.status === "running" ? (
          <ActivityIndicator size="small" color={t.slate2} style={{ width: 14, height: 14, transform: [{ scale: 0.7 }] }} />
        ) : item.status === "error" ? (
          <X size={14} color={t.warning} />
        ) : (
          <Icon size={14} color={t.slate} />
        )}
        <Text numberOfLines={1} weight="500" style={{ fontSize: 13, flex: 1, color: item.status === "error" ? t.warning : t.white }}>{item.label}</Text>
        {can ? <ChevronRight size={14} color={t.slate} style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }} /> : null}
      </Pressable>
      {open && item.detail ? <DetailView d={item.detail} /> : null}
    </View>
  );
}

/** Code shown in a scrollable mono block (long lines scroll sideways). */
function CodeBlock({ text, maxHeight = 280, render }: { text: string; maxHeight?: number; render?: (line: string, i: number) => ReactNode }) {
  const t = useTheme();
  const lines = text.split("\n").slice(0, 400);
  return (
    <ScrollView style={{ maxHeight }} nestedScrollEnabled>
      <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={false}>
        <View style={{ paddingVertical: 4 }}>
          {lines.map((l, i) =>
            render ? (
              render(l, i)
            ) : (
              <Text key={i} mono selectable style={{ fontSize: 11, lineHeight: 16, paddingHorizontal: 10, color: t.slate2 }}>{l || " "}</Text>
            ),
          )}
        </View>
      </ScrollView>
    </ScrollView>
  );
}

/** What a tool did: code, a diff, a command and its output, or what a check found. */
export function DetailView({ d }: { d: ToolDetail }) {
  const t = useTheme();
  return (
    <View style={{ marginLeft: 22, marginVertical: 4, borderRadius: 8, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.obsidian, overflow: "hidden" }}>
      {d.path ? <Text mono tone="slate" numberOfLines={1} style={{ fontSize: 11, paddingHorizontal: 10, paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: t.lineSoft }}>{d.path}</Text> : null}
      {d.command ? <Text mono selectable tone="white" style={{ fontSize: 11.5, paddingHorizontal: 10, paddingTop: 6 }}>$ {d.command}</Text> : null}
      {d.output ? <CodeBlock text={d.output} maxHeight={220} /> : null}
      {d.exitCode !== undefined ? <Text mono tone="slate" style={{ fontSize: 11, paddingHorizontal: 10, paddingBottom: 4 }}>Exit code: {d.exitCode}</Text> : null}
      {d.diff ? (
        <CodeBlock
          text={d.diff}
          render={(l, i) => {
            const add = l.startsWith("+") && !l.startsWith("+++");
            const del = l.startsWith("-") && !l.startsWith("---");
            return (
              <Text key={i} mono selectable style={{ fontSize: 11, lineHeight: 16, paddingHorizontal: 10, color: add ? t.success : del ? t.danger : l.startsWith("@@") ? VIOLET : t.slate2, backgroundColor: add ? `${t.success}14` : del ? `${t.danger}14` : "transparent" }}>
                {l || " "}
              </Text>
            );
          }}
        />
      ) : null}
      {d.code ? <CodeBlock text={d.code} /> : null}
      {d.problems?.length ? (
        <View style={{ paddingHorizontal: 10, paddingVertical: 6, gap: 2 }}>
          {d.problems.map((p, i) => (
            <Text key={i} selectable tone="warning" style={{ fontSize: 12 }}>• {p}</Text>
          ))}
        </View>
      ) : null}
      {d.text ? <Text selectable tone="slate2" style={{ fontSize: 12, paddingHorizontal: 10, paddingVertical: 6 }}>{d.text}</Text> : null}
      {d.truncated ? <Text tone="slate" style={{ fontSize: 11, paddingHorizontal: 10, paddingBottom: 6 }}>Shortened. The full file is in Code.</Text> : null}
    </View>
  );
}
