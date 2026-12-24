"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Search } from "lucide-react";

export interface SearchEntry {
  slug: string;
  title: string;
  summary: string;
  category: string;
  headings: string[];
  text: string;
}

/** Search across every article (titles and headings weigh more than body text). */
export function DocSearch({ index, autoFocus = false }: { index: SearchEntry[]; autoFocus?: boolean }) {
  const [q, setQ] = useState("");
  const results = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
    if (!words.length) return [];
    return index
      .map((e) => {
        const title = e.title.toLowerCase();
        const heads = e.headings.join(" ").toLowerCase();
        const body = `${e.summary} ${e.text}`.toLowerCase();
        let score = 0;
        for (const w of words) {
          if (!title.includes(w) && !heads.includes(w) && !body.includes(w)) return null;
          score += (title.includes(w) ? 6 : 0) + (heads.includes(w) ? 3 : 0) + (body.includes(w) ? 1 : 0);
        }
        const heading = e.headings.find((h) => words.some((w) => h.toLowerCase().includes(w)));
        return { e, score, heading };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);
  }, [q, index]);

  return (
    <div className="relative">
      <label className="flex items-center gap-2 rounded-xl border border-line bg-charcoal px-3 py-2.5 focus-within:border-pink/60">
        <Search className="size-4 text-slate" />
        <input
          autoFocus={autoFocus}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search the docs, e.g. refund, cancel, Vercel token"
          aria-label="Search the documentation"
          className="w-full bg-transparent text-sm text-white outline-none placeholder:text-slate"
        />
      </label>
      {q.trim().length > 1 && (
        <div className="absolute inset-x-0 top-full z-30 mt-2 max-h-[60vh] overflow-y-auto rounded-xl border border-line bg-charcoal p-1 shadow-xl">
          {results.length === 0 ? (
            <p className="px-3 py-3 text-sm text-slate">No articles match. Try other words, or ask the assistant (Help, bottom right).</p>
          ) : (
            results.map(({ e, heading }) => (
              <Link key={e.slug} href={`/docs/${e.slug}`} onClick={() => setQ("")} className="block rounded-lg px-3 py-2 hover:bg-charcoal-2">
                <p className="text-sm font-medium text-white">{e.title}</p>
                <p className="text-xs text-slate">
                  {e.category}
                  {heading ? ` · ${heading}` : ""}
                </p>
              </Link>
            ))
          )}
        </div>
      )}
    </div>
  );
}
