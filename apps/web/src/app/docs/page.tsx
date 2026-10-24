import type { Metadata } from "next";
import Link from "next/link";
import { DocsShell } from "@/components/docs/docs-shell";
import { DOC_CATEGORIES } from "@/lib/docs";

export const metadata: Metadata = {
  title: "Documentation",
  description: "How Codaq works: building apps with AI, publishing, plans, credits and billing, security and the API.",
};

const START = ["getting-started/quickstart", "billing/credits-and-usage", "billing/subscriptions", "help/troubleshooting"];

export default function DocsHome() {
  const all = DOC_CATEGORIES.flatMap((c) => c.docs);
  return (
    <DocsShell>
      <p className="eyebrow">Documentation</p>
      <h1 className="mt-3 text-4xl font-bold tracking-tight text-white">Codaq documentation</h1>
      <p className="mt-4 max-w-2xl text-lg text-slate">
        How Codaq builds, runs and publishes apps, what each plan includes, how credit is charged, and how to get help. Start with the
        quickstart, or search for what you need.
      </p>

      <div className="mt-8 grid gap-3 sm:grid-cols-2">
        {START.map((slug) => {
          const d = all.find((x) => x.slug === slug)!;
          return (
            <Link key={slug} href={`/docs/${slug}`} className="card card-hover p-5">
              <p className="font-medium text-white">{d.title}</p>
              <p className="mt-1 text-sm text-slate">{d.summary}</p>
            </Link>
          );
        })}
      </div>

      <div className="mt-14 space-y-12">
        {DOC_CATEGORIES.map((c) => (
          <section key={c.id} id={c.id}>
            <h2 className="text-xl font-semibold text-white">{c.title}</h2>
            <ul className="mt-4 grid gap-x-8 gap-y-4 sm:grid-cols-2">
              {c.docs.map((d) => (
                <li key={d.slug}>
                  <Link href={`/docs/${d.slug}`} className="text-pink hover:underline">
                    {d.title}
                  </Link>
                  <p className="mt-0.5 text-sm text-slate">{d.summary}</p>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </DocsShell>
  );
}
