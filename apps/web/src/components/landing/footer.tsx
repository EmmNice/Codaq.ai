import Image from "next/image";
import Link from "next/link";
import { StoreBadges } from "@/components/marketing/store-badges";
import { ArrowRight } from "lucide-react";
import { Logo } from "@codaq/ui";

export function FinalCta() {
  return (
    <section className="px-5 pb-24 sm:pb-32">
      <div data-reveal className="keep-dark relative mx-auto max-w-6xl overflow-hidden rounded-[28px] bg-[linear-gradient(120deg,#1a0b22,#2a0b2e_55%,#120a1e)]">
        <Image src="/images/cta-laptop-glow.jpg" alt="A laptop glowing in a dark room" fill sizes="(min-width: 1152px) 1152px, 100vw" className="object-cover object-[70%_50%]" />
        <div className="absolute inset-0 bg-gradient-to-r from-black/85 via-black/55 to-transparent max-sm:bg-black/60" />
        <div className="relative max-w-xl px-7 py-16 sm:px-12 sm:py-24">
          <h2 className="text-4xl leading-[1.05] font-medium tracking-tight text-white sm:text-6xl">Start building today</h2>
          <p className="mt-5 text-lg text-white/80">Sign up and get $5 of AI credit. No card needed.</p>
          <div className="mt-9 flex flex-wrap gap-3">
            <Link href="/signup" className="btn-primary px-6 py-3 text-base">
              Start for free <ArrowRight className="size-4" />
            </Link>
            <Link href="#pricing" className="btn rounded-xl border border-white/40 px-6 py-3 text-base text-white hover:bg-white/10">
              See pricing
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

const COLUMNS = [
  { title: "Product", links: [["Features", "/features"], ["Platform", "/platform"], ["Pricing", "/pricing"], ["Docs", "/docs"]] },
  { title: "Get started", links: [["Sign up free", "/signup"], ["Log in", "/login"]] },
  { title: "Company", links: [["Contact", "/contact"], ["Terms of Service", "/legal/terms"], ["Privacy Policy", "/legal/privacy"], ["All policies", "/legal"]] },
] as const;

export function Footer() {
  return (
    <footer className="border-t border-line-soft">
      <div className="mx-auto grid max-w-7xl gap-10 px-5 py-14 md:grid-cols-[1.5fr_repeat(3,1fr)] lg:px-8">
        <div>
          <Logo tagline />
          <p className="mt-5 max-w-xs text-sm text-slate">Build and publish apps by describing them.</p>
          <div className="mt-6">
            <StoreBadges />
          </div>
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
          <p>© {new Date().getFullYear()} ENICE Technology Limited. Codaq is a product of ENICE Technology Limited.</p>
          <p className="flex flex-wrap gap-4">
            <a href="/legal/terms" className="hover:text-white">Terms</a>
            <a href="/legal/privacy" className="hover:text-white">Privacy</a>
            <a href="/legal/cookies" className="hover:text-white">Cookies</a>
            <a href="/legal/acceptable-use" className="hover:text-white">Acceptable use</a>
          </p>
        </div>
      </div>
    </footer>
  );
}
