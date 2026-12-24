import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { headingId } from "@/lib/docs";

/**
 * Markdown for the docs: headings (## and ###, with anchors), paragraphs, lists, tables, fenced
 * code, "> Note:" callouts, **bold**, *italic*, `code` and [links](...). Built from React
 * elements at build time; the content is ours, but nothing is injected as raw HTML anyway.
 */
export function DocMarkdown({ source }: { source: string }) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  const key = () => out.length;

  while (i < lines.length) {
    const line = lines[i]!;

    const fence = line.match(/^```(\w*)\s*$/);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) code.push(lines[i++]!);
      i++;
      out.push(
        <pre key={key()} className="my-5 overflow-x-auto rounded-xl border border-line bg-charcoal-2 px-4 py-3 font-mono text-[13px] leading-relaxed text-white">
          <code>{code.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    const h = line.match(/^(#{2,3})\s+(.+)$/);
    if (h) {
      const text = h[2]!.trim();
      const id = headingId(text);
      out.push(
        h[1] === "##" ? (
          <h2 key={key()} id={id} className="group mt-12 scroll-mt-24 text-2xl font-semibold tracking-tight text-white">
            {inline(text)}
            <a href={`#${id}`} aria-label="Link to this section" className="ml-2 text-slate opacity-0 group-hover:opacity-100">#</a>
          </h2>
        ) : (
          <h3 key={key()} id={id} className="mt-8 scroll-mt-24 text-lg font-semibold text-white">
            {inline(text)}
          </h3>
        ),
      );
      i++;
      continue;
    }

    if (/^\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i]!)) {
        const cells = lines[i]!.trim().slice(1, -1).split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{3,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      const [head, ...body] = rows;
      out.push(
        <div key={key()} className="my-6 overflow-x-auto rounded-xl border border-line">
          <table className="w-full text-left text-sm">
            <thead className="bg-charcoal-2 text-xs text-slate-2">
              <tr>{head!.map((c, k) => <th key={k} className="px-3 py-2.5 align-bottom font-semibold">{inline(c)}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {body.map((r, k) => (
                <tr key={k}>{r.map((c, j) => <td key={j} className={j === 0 ? "px-3 py-2.5 align-top text-white" : "px-3 py-2.5 align-top text-slate-2"}>{inline(c)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (line.startsWith(">")) {
      const quote: string[] = [];
      while (i < lines.length && lines[i]!.startsWith(">")) quote.push(lines[i++]!.replace(/^>\s?/, ""));
      const text = quote.join(" ");
      const warn = /^\*\*(Important|Warning)/.test(text);
      out.push(
        <div key={key()} className={warn ? "my-6 rounded-xl border border-warning/40 bg-warning/[0.07] px-4 py-3 text-[15px] text-slate-2" : "my-6 rounded-xl border border-pink/30 bg-pink/[0.06] px-4 py-3 text-[15px] text-slate-2"}>
          {inline(text)}
        </div>,
      );
      continue;
    }

    const li = line.match(/^(\s*)([-*]|\d+\.)\s+/);
    if (li) {
      const ordered = /\d/.test(li[2]!);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i]!)) {
        let item = lines[i++]!.replace(/^\s*([-*]|\d+\.)\s+/, "");
        // Continuation lines indented under the item.
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]!) && !/^\s*([-*]|\d+\.)\s+/.test(lines[i]!)) item += " " + lines[i++]!.trim();
        items.push(item);
      }
      const Tag = ordered ? "ol" : "ul";
      out.push(
        <Tag key={key()} className={ordered ? "my-4 list-decimal space-y-2 pl-6 text-slate-2 marker:text-slate" : "my-4 list-disc space-y-2 pl-6 text-slate-2 marker:text-pink"}>
          {items.map((it, k) => <li key={k} className="pl-1 leading-relaxed">{inline(it)}</li>)}
        </Tag>,
      );
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(```|#{2,3}\s|\||>|\s*([-*]|\d+\.)\s)/.test(lines[i]!)) para.push(lines[i++]!.trim());
    out.push(
      <p key={key()} className="my-4 leading-relaxed text-slate-2">
        {inline(para.join(" "))}
      </p>,
    );
  }
  return <>{out}</>;
}

function inline(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|\[[^\]]+\]\([^)]+\))/g).map((part, k) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return <code key={k} className="rounded bg-charcoal-2 px-1.5 py-0.5 font-mono text-[0.88em] text-white">{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={k} className="font-semibold text-white">{part.slice(2, -2)}</strong>;
    if (/^\*[^*\s][^*]*\*$/.test(part)) return <em key={k}>{part.slice(1, -1)}</em>;
    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link) {
      const href = link[2]!;
      const external = /^(https?:|mailto:)/.test(href);
      return external ? (
        <a key={k} href={href} className="text-pink underline-offset-2 hover:underline" target={href.startsWith("http") ? "_blank" : undefined} rel="noreferrer">{link[1]}</a>
      ) : (
        <Link key={k} href={href} className="text-pink underline-offset-2 hover:underline">{link[1]}</Link>
      );
    }
    return <Fragment key={k}>{part}</Fragment>;
  });
}
