#!/usr/bin/env node
/**
 * Keeps code comments about the code, not about test runs: fails on comments that narrate
 * incidents ("(live: ...)", "(eval big-build, 2026-10-28)"), name tools or sessions, or cite run ids.
 * Only comments are checked (strings, prompts and copy are left alone).
 *
 *   node scripts/check-comment-style.mjs
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(new URL("../services/api/package.json", import.meta.url));
const ts = require("typescript");

const RULES = [
  { re: /\(live[,:)]/i, why: "test-run narration (\"(live: ...)\")" },
  { re: /\((eval|lab|clinic|acceptance)\b[^)]*\b20\d\d-\d\d-\d\d[^)]*\)/i, why: "dated test-run note" },
  { re: /\b(seen|found|happened|hit) (on|in) 20\d\d-\d\d-\d\d\b/i, why: "dated incident note" },
  { re: /\bKiro\b/, why: "tool name" },
  { re: /\b(clinic|acceptance|small) run\b|\b(Build Board|phased-build) agent\b/i, why: "test-run or session name" },
];

const files = execFileSync("git", ["ls-files", "*.ts", "*.tsx", "*.mjs", "*.js"], { encoding: "utf8" })
  .split("\n")
  .filter((f) => f && !/(^|\/)(node_modules|dist|cdk\.out|\.next|out)\//.test(f) && !f.startsWith("scripts/check-comment-style"));

const problems = [];
for (const file of files) {
  const src = readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : file.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  const seen = new Set();
  const visit = (node) => {
    for (const r of [...(ts.getLeadingCommentRanges(src, node.getFullStart()) ?? []), ...(ts.getTrailingCommentRanges(src, node.getEnd()) ?? [])]) {
      if (seen.has(r.pos)) continue;
      seen.add(r.pos);
      const text = src.slice(r.pos, r.end);
      for (const rule of RULES) {
        if (rule.re.test(text)) {
          const line = sf.getLineAndCharacterOfPosition(r.pos).line + 1;
          problems.push(`${file}:${line}: ${rule.why}: ${text.replace(/\s+/g, " ").slice(0, 120)}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

if (problems.length) {
  console.error(`Comments should explain the code, not test runs (${problems.length}):\n${problems.join("\n")}`);
  process.exit(1);
}
console.log(`${files.length} files: comment style ok.`);
