/**
 * Turns the documentation into knowledge for the support assistant, so it answers from the same
 * text customers read. Each "## " section of each article becomes one entry. Run before the API
 * is bundled (infra prebuild does it):
 *   npx tsx scripts/export-docs-knowledge.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DOC_CATEGORIES, loadDoc } from "../src/lib/docs";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "../../../services/api/src/lib/docs-knowledge.json");

interface Entry {
  id: string;
  title: string;
  url: string;
  tags: string[];
  body: string;
}

const entries: Entry[] = [];
for (const category of DOC_CATEGORIES) {
  for (const doc of category.docs) {
    const md = loadDoc(doc.slug);
    const parts = md.split(/^## /m);
    const intro = parts.shift()!.trim();
    const sections = [{ heading: "", text: intro }, ...parts.map((p) => ({ heading: p.slice(0, p.indexOf("\n")).trim(), text: p.slice(p.indexOf("\n") + 1).trim() }))];
    for (const s of sections) {
      if (s.text.length < 40) continue;
      entries.push({
        id: `docs:${doc.slug}${s.heading ? `#${s.heading.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` : ""}`,
        title: s.heading ? `${doc.title}: ${s.heading}` : doc.title,
        url: `/docs/${doc.slug}`,
        tags: [category.title.toLowerCase(), ...doc.title.toLowerCase().split(/\W+/).filter((w) => w.length > 3)],
        // Links inside the docs become plain text with the path, which the assistant can quote.
        body: s.text.replace(/\[([^\]]+)\]\((\/docs\/[^)]+)\)/g, "$1 ($2)").replace(/\n{3,}/g, "\n\n"),
      });
    }
  }
}

fs.writeFileSync(out, JSON.stringify(entries, null, 1) + "\n");
console.log(`docs knowledge: ${entries.length} sections → ${path.relative(process.cwd(), out)}`);
