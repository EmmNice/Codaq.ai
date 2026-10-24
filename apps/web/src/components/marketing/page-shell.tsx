import { Footer, FinalCta } from "@/components/landing/footer";
import { Navbar } from "@/components/landing/navbar";
import { RevealOnScroll } from "@/components/landing/reveal";
import { SupportAssistant } from "@/components/support/assistant";

/** Layout for the public pages linked from the navigation and footer. */
export function MarketingPage({ eyebrow, title, intro, children, cta = true }: { eyebrow: string; title: string; intro: string; children: React.ReactNode; cta?: boolean }) {
  return (
    <>
      <Navbar />
      <main className="select-none">
        <header className="mx-auto max-w-4xl px-5 pt-36 text-center sm:pt-44">
          <p className="eyebrow">{eyebrow}</p>
          <h1 className="mt-4 text-5xl leading-[1.05] font-medium tracking-tight text-balance text-white sm:text-6xl">{title}</h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg text-pretty text-slate">{intro}</p>
        </header>
        {children}
        {cta && <FinalCta />}
      </main>
      <Footer />
      <RevealOnScroll />
      <SupportAssistant />
    </>
  );
}
