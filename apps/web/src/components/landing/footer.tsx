import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Logo, LogoMark } from "@/components/brand/logo";

export function FinalCta() {
  return (
    <section className="relative px-5 py-24 sm:py-32">
      <div
        data-reveal
        className="relative mx-auto max-w-5xl overflow-hidden rounded-3xl border border-pink/40 bg-charcoal px-6 py-16 text-center shadow-[0_0_120px_-30px_rgb(255_19_240/0.7)] sm:px-16"
      >
        <div aria-hidden className="grid-bg absolute inset-0 opacity-60 [mask-image:radial-gradient(circle,black,transparent_70%)]" />
        <div aria-hidden className="absolute -top-32 left-1/2 size-80 -translate-x-1/2 rounded-full bg-pink/30 blur-[110px]" />
        <div className="relative">
          <LogoMark className="mx-auto size-16" animated />
          <h2 className="mt-8 text-4xl font-bold tracking-tight text-balance text-white sm:text-5xl">
            Your next app is one prompt away.
          </h2>
          <p className="mx-auto mt-4 max-w-xl text-lg text-slate">
            Start with $5 in free AI credits. No card, no setup — just describe what you want.
          </p>
          <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link href="/signup" className="btn-primary px-6 py-3 text-base">
              Start building free <ArrowRight className="size-4" />
            </Link>
            <Link href="#pricing" className="btn-outline px-6 py-3 text-base">
              See pricing
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

// Legal pages (Terms, Privacy, Acceptable Use) must be added before launch — Stripe and the
// Google/GitHub OAuth consent screens require public policy URLs.
const COLUMNS = [
  { title: "Product", links: [["Features", "/#features"], ["Pricing", "/#pricing"], ["Security", "/#security"], ["Docs", "/docs"]] },
  { title: "Get started", links: [["Sign up free", "/signup"], ["Log in", "/login"]] },
  { title: "Company", links: [["Contact", "mailto:hello@codaq.com"]] },
] as const;

export function Footer() {
  return (
    <footer className="border-t border-line-soft">
      <div className="mx-auto grid max-w-7xl gap-10 px-5 py-14 md:grid-cols-[1.5fr_repeat(3,1fr)] lg:px-8">
        <div>
          <Logo tagline />
          <p className="mt-5 max-w-xs text-sm text-slate">The AI app builder that writes, runs and ships real code.</p>
        </div>
        {COLUMNS.map((c) => (
          <div key={c.title}>
            <h3 className="text-sm font-semibold text-white">{c.title}</h3>
            <ul className="mt-4 space-y-2.5 text-sm">
              {c.links.map(([label, href]) => (
                <li key={label}>
                  <Link href={href} className="text-slate transition hover:text-white">
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-line-soft">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-3 px-5 py-6 text-xs text-slate sm:flex-row lg:px-8">
          <p>© {new Date().getFullYear()} Codaq.ai. All rights reserved.</p>
          <p>Built on AWS.</p>
        </div>
      </div>
    </footer>
  );
}
