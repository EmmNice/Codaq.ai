import type { Metadata } from "next";
import { Award, Code2, HeartHandshake, Lightbulb, MessageCircle, Palette, Rocket, Sparkles, Users } from "lucide-react";
import { FeatureSection, type FeatureItem } from "@/components/marketing/feature-grid";
import { MarketingPage } from "@/components/marketing/page-shell";
import { AmbassadorApply } from "./ambassador-apply";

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

const PERKS = [
  "A direct line to the Codaq team, and early access to new features",
  "Free Codaq credit to build and show what's possible",
  "An Ambassador badge and a profile on our community page",
  "Invitations to host workshops, demos and meetups",
  "Exclusive Codaq merch and swag",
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
        <a href="#ambassadors" className="btn-outline px-6 py-3 text-base">
          Become an Ambassador
        </a>
      </div>

      <div className="mt-20">
        <FeatureSection id="who" eyebrow="Who's here" title="Everyone who builds is welcome" intro="Whatever you're making and wherever you're starting from, there's a place for you." items={WHO} />
        <FeatureSection id="get" eyebrow="What you get" title="More than a chat room" intro="A place to learn faster, ship sooner and make friends along the way." items={GET} />
      </div>

      <section id="ambassadors" className="scroll-mt-24 border-t border-line-soft py-20">
        <div className="mx-auto grid max-w-6xl gap-10 px-5 lg:grid-cols-[1fr_1.15fr]">
          <div data-reveal>
            <p className="eyebrow">Ambassador program</p>
            <h2 className="mt-3 text-3xl font-medium tracking-tight text-white sm:text-4xl">Become a Codaq Ambassador</h2>
            <p className="mt-4 text-lg text-slate">
              Ambassadors are the heart of our community. They help new builders, share what they make and bring Codaq to their schools, companies and cities. If that sounds like you, we&apos;d love to hear from you.
            </p>
            <ul className="mt-6 space-y-3">
              {PERKS.map((p) => (
                <li key={p} className="flex gap-3 text-slate-2">
                  <Award className="mt-0.5 size-5 shrink-0 text-pink" strokeWidth={1.75} /> {p}
                </li>
              ))}
            </ul>
            <p className="mt-6 text-sm text-slate">We read every application personally and reply by email, usually within a week.</p>
          </div>
          <AmbassadorApply />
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
