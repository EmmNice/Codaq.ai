import { View } from "react-native";
import { useTheme } from "@/lib/theme";
import { Text } from "./ui";

/**
 * Press and hold any block to highlight text and copy it (native selection: handles, Copy,
 * Select all). A single tap does nothing, so scrolling the chat never copies by accident.
 */
const useSel = () => {
  const t = useTheme();
  return { selectable: true, selectionColor: `${t.pink}55` } as const;
};

/**
 * Small Markdown renderer for agent replies (the web uses its Markdown component): paragraphs,
 * "-"/"*"/"1." lists, ### headings, ``` code blocks, **bold** and `code`.
 */
function Inline({ text, size }: { text: string; size: number }) {
  const t = useTheme();
  const sel = useSel();
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean);
  return (
    <Text {...sel} style={{ fontSize: size, lineHeight: size * 1.55 }}>
      {parts.map((p, i) =>
        p.startsWith("**") && p.endsWith("**") ? (
          <Text key={i} tone="white" weight="600" style={{ fontSize: size }}>{p.slice(2, -2)}</Text>
        ) : p.startsWith("`") && p.endsWith("`") ? (
          <Text key={i} mono style={{ fontSize: size - 2, color: t.pink300, backgroundColor: t.fill }}>{p.slice(1, -1)}</Text>
        ) : (
          p
        ),
      )}
    </Text>
  );
}

export function Markdown({ text, size = 15 }: { text: string; size?: number }) {
  const t = useTheme();
  const sel = useSel();
  const blocks: React.ReactNode[] = [];
  const lines = text.replace(/\r/g, "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith("```")) {
      const code: string[] = [];
      while (++i < lines.length && !lines[i]!.startsWith("```")) code.push(lines[i]!);
      blocks.push(
        <View key={i} style={{ borderRadius: 8, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.obsidian, padding: 10 }}>
          <Text mono {...sel} style={{ fontSize: 12, lineHeight: 18 }}>{code.join("\n")}</Text>
        </View>,
      );
      continue;
    }
    if (!line.trim()) continue;
    const heading = line.match(/^#{1,4}\s+(.*)/);
    if (heading) {
      blocks.push(<Text key={i} {...sel} tone="white" weight="600" style={{ fontSize: size }}>{heading[1]}</Text>);
      continue;
    }
    const item = line.match(/^\s*(?:[-*•]|(\d+)[.)])\s+(.*)/);
    if (item) {
      blocks.push(
        <View key={i} style={{ flexDirection: "row", gap: 8, paddingLeft: 2 }}>
          <Text style={{ fontSize: size, lineHeight: size * 1.55, minWidth: 14 }}>{item[1] ? `${item[1]}.` : "•"}</Text>
          <View style={{ flex: 1 }}>
            <Inline text={item[2]!} size={size} />
          </View>
        </View>,
      );
      continue;
    }
    blocks.push(<Inline key={i} text={line} size={size} />);
  }
  return <View style={{ gap: 8 }}>{blocks}</View>;
}
