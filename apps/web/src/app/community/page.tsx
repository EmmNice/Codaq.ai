import type { Metadata } from "next";
import { Award, ArrowRight, Code2, HeartHandshake, Lightbulb, MessageCircle, Palette, Rocket, Sparkles, Users } from "lucide-react";
import { FeatureSection, type FeatureItem } from "@/components/marketing/feature-grid";
import { MarketingPage } from "@/components/marketing/page-shell";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Community",
  description: "Join the Codaq community: developers, designers, founders and makers building apps with AI, sharing what they make and helping each other. Become a Codaq Ambassador.",
};

const DISCORD = "https://discord.gg/7AzRW26UA";

const WHO: FeatureItem[] = [
  { icon: Code2, title: "Developers", body: "Engineers who use Codaq to move faster: share prompts that work, review each other's apps and swap tips on databases, deploys and APIs." },
  { icon: Palette, title: "Designers", body: "People who care how things look and feel. Turn designs into working apps and help others make theirs beautiful." },
  { icon: Rocket, title: "Founders and makers", body: "Builders with an idea and a deadline. Launch your first version, get feedback early and meet people who've done it." },
  { icon: Lightbulb, title: "Curious beginners", body: "Never written code? You're welcome here. Ask anything: someone has had the same question, and the community is friendly." },
];

const GET: FeatureItem[] = [
  { icon: MessageCircle, title: "Help when you're stuck", body: "Ask a question and get answers from people building the same kind of app, and from the Codaq team." },
  { icon: Sparkles, title: "Show what you built", body: "Share your app, get honest feedback and inspire the next builder. The best projects get featured." },
  { icon: Users, title: "Meet your people", body: "Find collaborators, co-founders and friends who are as excited about building as you are." },
  { icon: HeartHandshake, title: "Shape Codaq", body: "Tell us what to build next. Community members try new features first and talk directly with the team." },
];

export default function CommunityPage() {
  return (
    <MarketingPage
      eyebrow="Community"
      title="Build with people who love building"
      intro="The Codaq community brings together developers, designers, founders and passionate makers who build apps with AI, share what they make and help each other get unstuck."
      cta={false}
    >
      <div className="mx-auto mt-10 flex max-w-4xl flex-wrap justify-center gap-3 px-5">
        <a href={DISCORD} target="_blank" rel="noreferrer noopener" className="btn-primary px-6 py-3 text-base">
          Join our Discord
        </a>
        <Link href="/ambassadors" className="btn-outline px-6 py-3 text-base">
          Become an Ambassador
        </Link>
      </div>

      <div className="mt-20">
        <FeatureSection id="who" eyebrow="Who's here" title="Everyone who builds is welcome" intro="Whatever you're making and wherever you're starting from, there's a place for you." items={WHO} />
        <FeatureSection id="get" eyebrow="What you get" title="More than a chat room" intro="A place to learn faster, ship sooner and make friends along the way." items={GET} />
      </div>

      {/* The Ambassador program has its own page (/ambassadors); here it is one short card. */}
      <section className="border-t border-line-soft py-20">
        <div className="mx-auto max-w-4xl px-5">
          <Link href="/ambassadors" data-reveal className="card group flex flex-col gap-5 p-8 transition hover:border-pink/50 sm:flex-row sm:items-center">
            <span className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-pink/10 text-pink">
              <Award className="size-7" strokeWidth={1.75} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="eyebrow">Ambassador program</span>
              <span className="mt-2 block text-2xl font-medium tracking-tight text-white">Lead the community with us</span>
              <span className="mt-2 block text-slate">Help new builders, host workshops and represent Codaq where you are. See what&apos;s included and apply.</span>
            </span>
            <ArrowRight className="size-6 shrink-0 text-pink transition group-hover:translate-x-1" />
          </Link>
        </div>
      </section>

      <section className="border-t border-line-soft py-20 text-center">
        <div className="mx-auto max-w-2xl px-5">
          <h2 className="text-3xl font-medium tracking-tight text-white">Come say hello</h2>
          <p className="mt-3 text-lg text-slate">Introduce yourself, tell us what you&apos;re building, and meet the community.</p>
          <a href={DISCORD} target="_blank" rel="noreferrer noopener" className="btn-primary mt-8 inline-flex px-6 py-3 text-base">
            Join the Codaq community
          </a>
        </div>
      </section>
    </MarketingPage>
  );
}
