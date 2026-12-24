import type { Metadata } from "next";
import Link from "next/link";
import { Award, CalendarCheck, Gift, Megaphone, Star } from "lucide-react";
import { FeatureSection, type FeatureItem } from "@/components/marketing/feature-grid";
import { MarketingPage } from "@/components/marketing/page-shell";

export const metadata: Metadata = {
  title: "Codaq Ambassadors",
  description: "Become a Codaq Ambassador: help new builders, host workshops and represent Codaq in your school, company or city.",
};

const PERKS = [
  "A direct line to the Codaq team, and early access to new features",
  "Free Codaq credit to build and show what's possible",
  "An Ambassador badge and a profile on our community page",
  "Invitations to host workshops, demos and meetups",
  "Exclusive Codaq merch and swag",
];

const DO: FeatureItem[] = [
  { icon: Megaphone, title: "Share what you build", body: "Post your Codaq apps, tips and stories, and show others what's possible." },
  { icon: CalendarCheck, title: "Host and teach", body: "Run a workshop, a demo or a meetup at your school, company or in your city. We'll help with content and credit." },
  { icon: Star, title: "Help new builders", body: "Welcome people in the community and help them get unstuck. Kindness counts more than expertise." },
];

const STEPS = [
  ["Apply", "Log in and tell us about you, what you're building and why you want to join."],
  ["We review", "Our team reads every application personally, usually within a week."],
  ["Welcome aboard", "Approved Ambassadors get an email with next steps, credit and the Ambassador channel."],
] as const;

export default function AmbassadorsPage() {
  return (
    <MarketingPage eyebrow="Ambassador program" title="Become a Codaq Ambassador" intro="Ambassadors are the heart of the Codaq community. They help new builders, share what they make and bring Codaq to their schools, companies and cities." cta={false}>
      <div className="mx-auto mt-10 flex max-w-4xl flex-wrap justify-center gap-3 px-5">
        <Link href="/ambassadors/apply" className="btn-primary px-6 py-3 text-base">Apply now</Link>
        <Link href="/community" className="btn-outline px-6 py-3 text-base">About the community</Link>
      </div>

      <section className="mt-20 border-t border-line-soft py-20">
        <div className="mx-auto grid max-w-6xl gap-10 px-5 lg:grid-cols-2">
          <div data-reveal>
            <p className="eyebrow">What you get</p>
            <h2 className="mt-3 text-3xl font-medium tracking-tight text-white sm:text-4xl">Perks for Ambassadors</h2>
            <ul className="mt-6 space-y-3">
              {PERKS.map((p) => (
                <li key={p} className="flex gap-3 text-slate-2">
                  <Gift className="mt-0.5 size-5 shrink-0 text-pink" strokeWidth={1.75} /> {p}
                </li>
              ))}
            </ul>
          </div>
          <div data-reveal>
            <p className="eyebrow">How it works</p>
            <h2 className="mt-3 text-3xl font-medium tracking-tight text-white sm:text-4xl">Three simple steps</h2>
            <ol className="mt-6 space-y-5">
              {STEPS.map(([title, body], i) => (
                <li key={title} className="flex gap-4">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-pink/15 text-sm font-semibold text-pink">{i + 1}</span>
                  <span>
                    <span className="block font-medium text-white">{title}</span>
                    <span className="mt-0.5 block text-sm text-slate">{body}</span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      <FeatureSection id="do" eyebrow="What Ambassadors do" title="Build, share and help" intro="No fixed hours, no sales targets. Do what you enjoy, as much as you can." items={DO} />

      <section className="border-t border-line-soft py-20 text-center">
        <div data-reveal className="mx-auto max-w-2xl px-5">
          <Award className="mx-auto size-8 text-pink" strokeWidth={1.75} />
          <h2 className="mt-3 text-3xl font-medium tracking-tight text-white">Ready to join us?</h2>
          <p className="mt-3 text-slate">The application takes about five minutes. Sign in with your Codaq account and we&apos;ll fill in your details.</p>
          <Link href="/ambassadors/apply" className="btn-primary mt-8 inline-flex px-6 py-3 text-base">
            Apply now
          </Link>
        </div>
      </section>
    </MarketingPage>
  );
}
