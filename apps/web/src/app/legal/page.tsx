import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/landing/footer";
import { Navbar } from "@/components/landing/navbar";
import { LEGAL_DOCS } from "@/lib/legal";

export const metadata: Metadata = { title: "Legal", description: "Codaq's terms, policies and how to contact us about them." };

export default function LegalIndex() {
  return (
    <>
      <Navbar />
      <main className="mx-auto max-w-3xl px-5 pt-28 pb-24">
        <p className="eyebrow">Legal</p>
        <h1 className="mt-3 text-4xl font-bold tracking-tight text-white">Terms and policies</h1>
        <p className="mt-4 text-slate">The agreements and policies that apply when you use Codaq, operated by ENICE Technology Limited.</p>
        <ul className="mt-10 divide-y divide-line-soft rounded-2xl border border-line">
          {LEGAL_DOCS.map((d) => (
            <li key={d.slug}>
              <Link href={`/legal/${d.slug}`} className="block px-5 py-4 hover:bg-charcoal-2">
                <p className="font-medium text-white">{d.title}</p>
                <p className="mt-0.5 text-sm text-slate">{d.summary}</p>
              </Link>
            </li>
          ))}
        </ul>
        <p className="mt-8 text-sm text-slate">
          Questions about these documents: <a className="text-pink" href="mailto:legal@getcodaq.com">legal@getcodaq.com</a>. Privacy requests:{" "}
          <a className="text-pink" href="mailto:privacy@getcodaq.com">privacy@getcodaq.com</a>.
        </p>
      </main>
      <Footer />
    </>
  );
}
