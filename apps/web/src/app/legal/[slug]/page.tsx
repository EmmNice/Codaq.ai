import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DocMarkdown } from "@/components/docs/doc-markdown";
import { Footer } from "@/components/landing/footer";
import { Navbar } from "@/components/landing/navbar";
import { LEGAL_DOCS, loadLegal } from "@/lib/legal";

type Params = { slug: string };
export const dynamicParams = false;

export function generateStaticParams(): Params[] {
  return LEGAL_DOCS.map((d) => ({ slug: d.slug }));
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { slug } = await params;
  const doc = LEGAL_DOCS.find((d) => d.slug === slug);
  return doc ? { title: doc.title, description: doc.summary } : {};
}

export default async function LegalPage({ params }: { params: Promise<Params> }) {
  const { slug } = await params;
  const doc = LEGAL_DOCS.find((d) => d.slug === slug);
  if (!doc) notFound();
  return (
    <>
      <Navbar />
      <main className="mx-auto grid max-w-6xl gap-10 px-5 pt-28 pb-24 lg:grid-cols-[230px_1fr]">
        <nav aria-label="Legal" className="h-fit space-y-1 lg:sticky lg:top-24">
          <Link href="/legal" className="mb-2 block text-xs font-semibold tracking-wide text-white uppercase">
            Legal
          </Link>
          {LEGAL_DOCS.map((d) => (
            <Link key={d.slug} href={`/legal/${d.slug}`} aria-current={d.slug === slug ? "page" : undefined} className={d.slug === slug ? "block rounded-lg px-3 py-1.5 text-sm text-pink" : "block rounded-lg px-3 py-1.5 text-sm text-slate hover:text-white"}>
              {d.title}
            </Link>
          ))}
        </nav>
        <article className="min-w-0 max-w-3xl">
          <h1 className="text-4xl font-bold tracking-tight text-white">{doc.title}</h1>
          <div className="mt-6">
            <DocMarkdown source={loadLegal(slug)} />
          </div>
        </article>
      </main>
      <Footer />
    </>
  );
}
