/**
 * Works out which environment variables a project needs, from its .env.example and from
 * variables referenced in code (process.env.X, import.meta.env.X, os.environ["X"]).
 */

const NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

export interface RequiredVar {
  key: string;
  /** Placeholder or comment from .env.example, shown as a hint. */
  hint?: string;
  source: ".env.example" | "code";
}

export function requiredEnvVars(files: Record<string, string>): RequiredVar[] {
  const found = new Map<string, RequiredVar>();

  for (const [path, content] of Object.entries(files)) {
    if (!/(^|\/)\.env\.example$/.test(path)) continue;
    let comment: string | undefined;
    for (const raw of content.split("\n")) {
      const line = raw.trim();
      if (line.startsWith("#")) {
        comment = line.replace(/^#\s*/, "") || comment;
        continue;
      }
      const m = line.match(/^(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/);
      if (m && NAME.test(m[1]!)) {
        const placeholder = m[2]!.replace(/^["']|["']$/g, "");
        found.set(m[1]!, { key: m[1]!, hint: comment ?? (placeholder || undefined), source: ".env.example" });
      }
      comment = undefined;
    }
  }

  const patterns = [/process\.env\.([A-Z][A-Z0-9_]+)/g, /import\.meta\.env\.([A-Z][A-Z0-9_]+)/g, /os\.environ(?:\.get)?\(?\[?["']([A-Z][A-Z0-9_]+)["']/g, /os\.Getenv\("([A-Z][A-Z0-9_]+)"\)/g];
  const ignore = new Set(["NODE_ENV", "PORT", "MODE", "DEV", "PROD", "BASE_URL", "SSR"]);
  for (const [path, content] of Object.entries(files)) {
    if (!/\.(jsx?|tsx?|mjs|cjs|py|go)$/.test(path)) continue;
    for (const re of patterns) {
      for (const m of content.matchAll(re)) {
        const key = m[1]!;
        if (!ignore.has(key) && !found.has(key)) found.set(key, { key, source: "code" });
      }
    }
  }
  return [...found.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function isValidEnvKey(key: string) {
  return NAME.test(key);
}
