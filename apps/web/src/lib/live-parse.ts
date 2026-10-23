/**
 * Parses the agent's streaming output so the UI can show files being written live.
 * Mirrors services/api/src/agent/prompt.ts (the server's parser is authoritative for saves).
 */
export interface LiveParse {
  message: string;
  files: Record<string, string>;
  deletes: string[];
  /** File currently being streamed (unterminated block), if any. */
  writing: string | null;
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

  const first = text.search(/<file path=|<delete path=/);
  let message = (first === -1 ? text : text.slice(0, first)).trim();
  // Hide a half-typed tag at the very end of the prose.
  message = message.replace(/<[^>]*$/, "");
  return { message, files, deletes, writing };
}
