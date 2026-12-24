#!/usr/bin/env node
/**
 * Fails if a change touches anything but comments in TypeScript/JavaScript files.
 *
 * Each changed file is compiled with comments stripped, at the base ref and in the working tree,
 * and the two outputs must match exactly. Use it on cleanup branches:
 *
 *   node scripts/check-comments-only.mjs origin/feat/platform-foundation
 */
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(new URL("../services/api/package.json", import.meta.url));
const ts = require("typescript");

const base = process.argv[2] ?? "origin/feat/platform-foundation";
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const changed = git("diff", "--name-only", "--diff-filter=M", base, "--")
  .split("\n")
  .filter((f) => /\.(ts|tsx|mts|js|jsx|mjs)$/.test(f));

const strip = (src, file) =>
  ts.transpileModule(src, {
    fileName: file,
    compilerOptions: { removeComments: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.Preserve, verbatimModuleSyntax: false },
    reportDiagnostics: false,
  }).outputText
    // An emptied JSX comment leaves `{}` behind; it renders nothing either way.
    .replace(/\{\s*\}/g, "{}");

const bad = [];
for (const file of changed) {
  if (!existsSync(file)) continue;
  const before = strip(git("show", `${base}:${file}`), file);
  const after = strip(readFileSync(file, "utf8"), file);
  if (before !== after) bad.push(file);
}

if (bad.length) {
  console.error(`Code changed (not just comments) in ${bad.length} file(s):\n${bad.map((f) => `  ${f}`).join("\n")}`);
  process.exit(1);
}
console.log(`${changed.length} changed file(s): comments only.`);
