/**
 * Parses the agent's streaming output so the app can show progress live. Copy of
 * apps/web/src/lib/live-parse.ts (which mirrors services/api/src/agent/prompt.ts; the server's
 * parser is what gets saved). Candidate to move into @codaq/core so all three share one copy.
 *
 *   <plan>…</plan>  <file path="…">…</file> …  <summary>…</summary>
 */
export interface LiveParse {
  plan: string[];
  /** Summary if present, else any prose before the first file. */
  message: string;
  files: Record<string, string>;
  deletes: string[];
  /** File currently being streamed (unterminated block), if any. */
  writing: string | null;
  /** True once the model has started the <summary> (all files are done). */
  summarizing: boolean;
}

function parsePlan(text: string): string[] {
  const body = text.match(/<plan>([\s\S]*?)(<\/plan>|$)/)?.[1] ?? "";
  return body
    .split("\n")
    .map((l) => l.replace(/^\s*[-*\d.)]+\s*/, "").trim())
    .filter((l) => l && !l.startsWith("<"))
    .slice(0, 8);
}

export function liveParse(text: string): LiveParse {
  const files: Record<string, string> = {};
  const deletes: string[] = [];
  let writing: string | null = null;

  const re = /<file path="([^"]+)">\n?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const path = m[1]!.trim();
    const start = m.index + m[0].length;
    const end = text.indexOf("</file>", start);
    let content = end === -1 ? text.slice(start) : text.slice(start, end);
    content = content.replace(/^```[\w-]*\n/, "").replace(/\n```\s*$/, "\n");
    files[path] = content;
    if (end === -1) {
      writing = path;
      break;
    }
    re.lastIndex = end + 7;
  }
  const del = /<delete path="([^"]+)"\s*\/>/g;
  while ((m = del.exec(text))) deletes.push(m[1]!.trim());

  const summary = text.match(/<summary>([\s\S]*?)(<\/summary>|$)/)?.[1];
  const first = text.search(/<file path=|<delete path=|<summary>/);
  const prose = (first === -1 ? text : text.slice(0, first)).replace(/<plan>[\s\S]*?(<\/plan>|$)/, "");
  const message = (summary ?? prose).trim().replace(/<[^>]*$/, ""); // hide a half-typed tag

  return { plan: parsePlan(text), message, files, deletes, writing, summarizing: summary !== undefined };
}
