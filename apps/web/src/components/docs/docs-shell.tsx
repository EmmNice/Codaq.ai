import Link from "next/link";
import { Footer } from "@/components/landing/footer";
import { Navbar } from "@/components/landing/navbar";
import { SupportAssistant } from "@/components/support/assistant";
import { DOC_CATEGORIES, searchIndex } from "@/lib/docs";
import { DocSearch } from "./doc-search";

/** Docs layout: search, the article list by category on the left, the page on the right. */
export function DocsShell({ active, children }: { active?: string; children: React.ReactNode }) {
  const index = searchIndex();
  return (
    <>
      <Navbar />
      <div className="mx-auto max-w-7xl px-5 pt-24 pb-24">
        <div className="grid gap-10 lg:grid-cols-[250px_1fr]">
          <aside className="lg:sticky lg:top-24 lg:h-[calc(100dvh-7rem)] lg:overflow-y-auto lg:pr-2">
            <DocSearch index={index} />
            <nav aria-label="Documentation" className="mt-6 hidden space-y-6 lg:block">
              <Link href="/docs" className={active ? "block text-sm text-slate hover:text-white" : "block text-sm font-medium text-pink"}>
                Documentation home
              </Link>
              {DOC_CATEGORIES.map((c) => (
                <div key={c.id}>
                  <p className="text-xs font-semibold tracking-wide text-white uppercase">{c.title}</p>
                  <ul className="mt-2 space-y-0.5 border-l border-line-soft">
                    {c.docs.map((d) => (
                      <li key={d.slug}>
                        <Link
                          href={`/docs/${d.slug}`}
                          aria-current={active === d.slug ? "page" : undefined}
                          className={active === d.slug ? "-ml-px block border-l border-pink py-1 pl-3 text-sm text-pink" : "-ml-px block border-l border-transparent py-1 pl-3 text-sm text-slate hover:border-line hover:text-white"}
                        >
                          {d.title}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </nav>
          </aside>
          <div className="min-w-0">{children}</div>
        </div>
      </div>
      <Footer />
      <SupportAssistant />
    </>
  );
}
