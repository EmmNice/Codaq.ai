/**
 * Where live evals write screenshots and scratch state: services/api/eval/results/artifacts/
 * (gitignored). Override with EVAL_ARTIFACTS to write elsewhere.
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ARTIFACTS = process.env.EVAL_ARTIFACTS ?? join(dirname(fileURLToPath(import.meta.url)), "results", "artifacts");

/** A file path under ARTIFACTS; its folder is created. */
export function artifact(...parts: string[]): string {
  const p = join(ARTIFACTS, ...parts);
  mkdirSync(dirname(p), { recursive: true });
  return p;
}

/** A folder under ARTIFACTS, created. */
export function artifactDir(...parts: string[]): string {
  const p = join(ARTIFACTS, ...parts);
  mkdirSync(p, { recursive: true });
  return p;
}
