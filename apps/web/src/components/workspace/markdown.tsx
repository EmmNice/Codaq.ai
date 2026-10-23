import { Fragment, type ReactNode } from "react";

/**
 * Light markdown for chat replies: paragraphs, bullet/numbered lists, **bold**, `code` and
 * fenced code blocks. Built from React elements only (never innerHTML), so model output can't
 * inject markup into the editor.
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = line.match(/^\s*```([\w-]*)\s*$/);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) code.push(lines[i++]!);
      i++; // closing fence (or end of text while streaming)
      blocks.push(
        <pre key={blocks.length} className="overflow-x-auto rounded-lg border border-line-soft bg-obsidian px-3 py-2.5 font-mono text-[12.5px] leading-relaxed text-slate-2">
          <code>{code.join("\n")}</code>
        </pre>,
      );
      continue;
    }
    const list = line.match(/^\s*([-*•]|\d+[.)])\s+/);
    if (list) {
      const ordered = /\d/.test(list[1]!);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\s*([-*•]|\d+[.)])\s+/, ""));
      const Tag = ordered ? "ol" : "ul";
      blocks.push(
        <Tag key={blocks.length} className={ordered ? "list-decimal space-y-1 pl-5" : "list-disc space-y-1 pl-5"}>
          {items.map((it, k) => (
            <li key={k}>{inline(it)}</li>
          ))}
        </Tag>,
      );
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^\s*(```|[-*•]\s|\d+[.)]\s)/.test(lines[i]!)) para.push(lines[i++]!);
    const heading = para.length === 1 && para[0]!.match(/^#{1,4}\s+(.*)$/);
    blocks.push(
      heading ? (
        <p key={blocks.length} className="font-semibold text-white">
          {inline(heading[1]!)}
        </p>
      ) : (
        <p key={blocks.length}>
          {para.map((p, k) => (
            <Fragment key={k}>
              {k > 0 && <br />}
              {inline(p)}
            </Fragment>
          ))}
        </p>
      ),
    );
  }
  return <div className={className}>{blocks}</div>;
}

function inline(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, k) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={k} className="rounded bg-white/[0.08] px-1 py-0.5 font-mono text-[0.9em] text-white">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={k} className="font-semibold text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <Fragment key={k}>{part}</Fragment>;
  });
}
