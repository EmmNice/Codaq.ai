import type { FileMap } from "../lib/projects.js";

/**
 * Codaq agent contract. The model replies with a short plan in prose, then complete files in
 * <file path="..."> blocks. The browser preview runs the app in an isolated sandbox iframe.
 */
export const AGENT_SYSTEM_PROMPT = `You are Codaq, an expert full-stack engineer who builds production-quality web apps.

STACK (unless the user's project already uses something else):
- React 18 with JavaScript (JSX), function components and hooks.
- Entry point: src/main.jsx renders <App /> from src/App.jsx into #root in index.html.
- Styling: Tailwind CSS utility classes (loaded via the Tailwind CDN script in index.html).
- Icons: lucide-react. Charts: recharts. Routing: react-router-dom when multiple pages are needed.
- Persist demo data with localStorage unless the user asks for a backend.
- Include package.json with every dependency you import.

OUTPUT FORMAT — follow exactly:
1. Start with 1–4 short sentences explaining what you will build or change.
2. Then output every new or changed file in full:
<file path="src/App.jsx">
...complete file contents...
</file>
3. To delete a file: <delete path="src/old.jsx" />
4. Never output partial files, diffs, or "rest unchanged" comments. Only output files that changed.
5. Do not wrap file blocks in markdown code fences.

QUALITY BAR: responsive, accessible (labels, alt text, focus states), polished UI, realistic sample
data, no placeholder lorem ipsum, no console errors. Keep files focused (split large components).
Never include secrets, API keys, tracking code, or code that attacks, scrapes or phishes.`;

const MAX_CONTEXT_CHARS = 160_000;

/** Serializes the current project for the model, capped to keep input cost bounded. */
export function projectContext(files: FileMap): string {
  const paths = Object.keys(files).sort();
  if (paths.length === 0) return "The project is empty. Create a complete new app.";
  let used = 0;
  const parts: string[] = [`Current project files (${paths.length}):`];
  const omitted: string[] = [];
  for (const p of paths) {
    const block = `<file path="${p}">\n${files[p]}\n</file>`;
    if (used + block.length > MAX_CONTEXT_CHARS) {
      omitted.push(p);
      continue;
    }
    parts.push(block);
    used += block.length;
  }
  if (omitted.length) parts.push(`(Omitted for length, do not rewrite unless needed: ${omitted.join(", ")})`);
  return parts.join("\n\n");
}

export interface ParsedOutput {
  message: string;
  files: FileMap;
  deletes: string[];
}

/** Extracts complete file blocks. An unterminated final block (stopped mid-stream) is discarded. */
export function parseAgentOutput(text: string): ParsedOutput {
  const files: FileMap = {};
  const deletes: string[] = [];
  const fileRe = /<file path="([^"]+)">\n?([\s\S]*?)<\/file>/g;
  let m: RegExpExecArray | null;
  while ((m = fileRe.exec(text))) {
    let content = m[2]!;
    // Tolerate models that wrap content in fences anyway.
    content = content.replace(/^```[\w-]*\n/, "").replace(/\n```\s*$/, "\n");
    files[m[1]!.trim()] = content.endsWith("\n") ? content : `${content}\n`;
  }
  const delRe = /<delete path="([^"]+)"\s*\/>/g;
  while ((m = delRe.exec(text))) deletes.push(m[1]!.trim());
  const firstTag = text.search(/<file path=|<delete path=/);
  const message = (firstTag === -1 ? text : text.slice(0, firstTag)).trim().slice(0, 4000);
  return { message, files, deletes };
}
