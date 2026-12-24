import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { DocMarkdown } from "@/components/docs/doc-markdown";
import { DocsShell } from "@/components/docs/docs-shell";
import { ALL_DOCS, docMeta, headingId, loadDoc, neighbours } from "@/lib/docs";

type Params = { slug: string[] };

export const dynamicParams = false;

export function generateStaticParams(): Params[] {
  return ALL_DOCS.map((d) => ({ slug: d.slug.split("/") }));
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const found = docMeta((await params).slug.join("/"));
  return found ? { title: `${found.doc.title} · Docs`, description: found.doc.summary } : {};
}

export default async function DocPage({ params }: { params: Promise<Params> }) {
  const slug = (await params).slug.join("/");
  const found = docMeta(slug);
  if (!found) notFound();
  const source = loadDoc(slug);
  const toc = [...source.matchAll(/^##\s+(.+)$/gm)].map((m) => m[1]!.trim());
  const { prev, next } = neighbours(slug);

  return (
    <DocsShell active={slug}>
      <div className="grid gap-10 xl:grid-cols-[1fr_200px]">
        <article className="min-w-0 max-w-3xl">
          <p className="text-sm text-slate">
            <Link href="/docs" className="hover:text-white">Docs</Link> / {found.category.title}
          </p>
          <h1 className="mt-2 text-4xl font-bold tracking-tight text-white">{found.doc.title}</h1>
          <p className="mt-3 text-lg text-slate">{found.doc.summary}</p>
          <div className="mt-6">
            <DocMarkdown source={source} />
          </div>
          <nav className="mt-16 grid gap-3 border-t border-line-soft pt-6 sm:grid-cols-2" aria-label="More articles">
            {prev ? (
              <Link href={`/docs/${prev.slug}`} className="card card-hover p-4">
                <span className="flex items-center gap-1 text-xs text-slate"><ArrowLeft className="size-3" /> Previous</span>
                <span className="mt-1 block text-white">{prev.title}</span>
              </Link>
            ) : <span />}
            {next && (
              <Link href={`/docs/${next.slug}`} className="card card-hover p-4 text-right">
                <span className="flex items-center justify-end gap-1 text-xs text-slate">Next <ArrowRight className="size-3" /></span>
                <span className="mt-1 block text-white">{next.title}</span>
              </Link>
            )}
          </nav>
        </article>
        {toc.length > 1 && (
          <aside className="hidden xl:block">
            <div className="sticky top-24">
              <p className="text-xs font-semibold tracking-wide text-white uppercase">On this page</p>
              <ul className="mt-3 space-y-1.5 text-sm">
                {toc.map((t) => (
                  <li key={t}>
                    <a href={`#${headingId(t)}`} className="text-slate hover:text-white">{t.replace(/[`*]/g, "")}</a>
                  </li>
                ))}
              </ul>
            </div>
          </aside>
        )}
      </div>
    </DocsShell>
  );
}
