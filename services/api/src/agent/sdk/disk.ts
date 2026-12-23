/**
 * The project map (path → text) written to the task's disk and read back. Storage keeps working
 * as before: the map is what gets saved as the next immutable version.
 */
import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

export type FileMap = Record<string, string>;

/** Never read back. Commands run elsewhere, so nothing else appears on this disk. */
const SKIP = new Set(["node_modules", ".git", ".claude"]);

/** Never written: files that could configure the agent (hooks, tool servers) from inside a project. */
export const isAgentConfig = (path: string): boolean => /(^|\/)(\.claude(\/|$)|\.mcp\.json$)/i.test(path);

export function insideRoot(root: string, path: string): boolean {
  const full = resolve(root, path);
  return full === resolve(root) || full.startsWith(resolve(root) + sep);
}

export async function writeProject(root: string, files: FileMap): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    if (!insideRoot(root, path)) throw new Error(`Path escapes the project: ${path}`);
    if (isAgentConfig(path)) continue;
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

export async function removeFiles(root: string, paths: Iterable<string>): Promise<void> {
  for (const path of paths) if (insideRoot(root, path)) await rm(join(root, path), { force: true });
}

/** Text files only. Symlinks are ignored, so a link can't pull outside files into the project. */
export async function readProject(root: string, dir = root): Promise<FileMap> {
  const out: FileMap = {};
  for (const name of await readdir(dir)) {
    if (SKIP.has(name)) continue;
    const full = join(dir, name);
    const info = await lstat(full);
    if (info.isDirectory()) Object.assign(out, await readProject(root, full));
    else if (info.isFile() && info.size <= 1_000_000) {
      const text = await readFile(full, "utf8");
      if (!text.includes("\u0000")) out[relative(root, full).split(sep).join("/")] = text;
    }
  }
  return out;
}
