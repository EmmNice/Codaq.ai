import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { cn } from "@codaq/ui";
import { CreditMeter } from "./credit-meter";
import { LivePreviewCard } from "./live-preview-card";
import { RoutingGraphic } from "./routing-graphic";

function Label({ children }: { children: React.ReactNode }) {
  return <p className="font-mono text-xs tracking-[0.22em] uppercase opacity-80">{children}</p>;
}

function FeatureCard({
  label,
  title,
  body,
  visual,
  className,
  stacked = false,
}: {
  label: string;
  title: string;
  body: string;
  visual: React.ReactNode;
  className?: string;
  /** Put the visual under the text instead of beside it. */
  stacked?: boolean;
}) {
  return (
    <article
      data-reveal
      className={cn(
        "relative overflow-hidden rounded-[28px] p-7 sm:p-10",
        stacked ? "flex flex-col gap-8" : "grid items-center gap-8 lg:grid-cols-[0.8fr_1.2fr]",
        className,
      )}
    >
      <div className="relative z-10 max-w-md">
        <Label>{label}</Label>
        <h3 className="mt-4 text-3xl leading-[1.1] font-medium tracking-tight sm:text-[2.6rem]">{title}</h3>
        <p className="mt-4 text-base leading-relaxed opacity-80 sm:text-lg">{body}</p>
      </div>
      <div className="relative z-10 flex justify-center lg:justify-end">{visual}</div>
    </article>
  );
}

const PLANS = [
  { name: "Free", active: true },
  { name: "Pro", active: false },
  { name: "Scale", active: false },
];

export function MeetCodaq() {
  return (
    <section id="features" className="scroll-mt-20 py-24 sm:py-32">
      <div className="mx-auto max-w-6xl px-5">
        <div data-reveal className="text-center">
          <h2 className="text-5xl font-medium tracking-tight text-white sm:text-6xl">
            Meet <span className="text-pink">Codaq</span>
          </h2>
          <p className="mt-4 text-lg text-slate sm:text-xl">From an idea to a working app, in one place.</p>
        </div>

        <div className="mt-14 space-y-5">
          <FeatureCard
            className="bg-gradient-to-br from-[#ff4fd8] to-[#c80fb8] text-white"
            label="Free to start"
            title="Build before you pay"
            body="Every new account gets $5 of AI credit. No card needed. Upgrade when you want more."
            visual={
              <div className="flex w-full max-w-sm flex-col gap-6">
                <ul className="space-y-1">
                  {PLANS.map((p) => (
                    <li
                      key={p.name}
                      className={cn(
                        "flex items-center gap-4 rounded-xl px-5 py-3 text-2xl",
                        p.active ? "bg-white text-[#0B0B0E]" : "text-white/85",
                      )}
                    >
                      <span className="grid grid-cols-3 gap-0.5" aria-hidden>
                        {Array.from({ length: 9 }).map((_, i) => (
                          <span key={i} className={cn("size-1 rounded-full", p.active ? "bg-pink" : "bg-white/60")} />
                        ))}
                      </span>
                      {p.name}
                    </li>
                  ))}
                </ul>
                <CreditMeter />
              </div>
            }
          />

          <article data-reveal className="relative overflow-hidden rounded-[28px] text-white">
            <Image
              src="/images/chat-collaboration.jpg"
              alt="Two people reviewing an app on a laptop"
              fill
              sizes="(min-width: 1152px) 1152px, 100vw"
              className="object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-black/85 via-black/60 to-black/30" />
            <div className="relative grid items-center gap-8 p-7 sm:p-10 lg:grid-cols-[0.8fr_1.2fr]">
              <div className="max-w-md">
                <Label>Codaq Chat</Label>
                <h3 className="mt-4 text-3xl leading-[1.1] font-medium tracking-tight sm:text-[2.6rem]">Ask, and it gets built</h3>
                <p className="mt-4 text-base leading-relaxed text-white/80 sm:text-lg">
                  Describe what you want in your own words. Codaq plans the work, writes the code and tells you what changed.
                </p>
              </div>
              <div className="ml-auto w-full max-w-sm space-y-3 py-4">
                {[
                  { who: "You", text: "I need a booking page for my salon." },
                  { who: "Codaq", text: "Here's the plan: services, a calendar, and a confirmation email." },
                  { who: "You", text: "Add a deposit at checkout." },
                  { who: "Codaq", text: "Done. Customers now pay 20% when they book." },
                ].map((m, i) => (
                  <div
                    key={i}
                    className={cn(
                      "w-fit max-w-[85%] rounded-2xl px-4 py-2.5 text-sm backdrop-blur-md",
                      m.who === "You" ? "ml-auto bg-white/20" : "bg-black/45",
                    )}
                  >
                    <p className="mb-0.5 text-[11px] text-white/60">{m.who}</p>
                    {m.text}
                  </div>
                ))}
              </div>
            </div>
          </article>

          <FeatureCard
            stacked
            className="bg-[#16161d] text-white ring-1 ring-white/10"
            label="Live preview"
            title="Watch your app come together"
            body="The code is written in a real editor while the app updates next to it. Check it on desktop, tablet and phone sizes."
            visual={<div className="w-full">{<LivePreviewCard />}</div>}
          />

          <FeatureCard
            className="bg-[radial-gradient(120%_120%_at_100%_0%,#ff7af5_0%,#ff13f0_40%,#a00b96_100%)] text-white"
            label="Model routing"
            title="The right model for each task"
            body="Small edits go to fast, low-cost models. New apps and big changes go to stronger ones. You don't pay top rates for simple work."
            visual={<RoutingGraphic />}
          />
        </div>

        <div data-reveal className="mt-10 flex flex-wrap items-center gap-6">
          <Link href="/signup" className="inline-flex items-center gap-6 rounded-2xl border-2 border-pink px-6 py-4 text-lg text-pink transition hover:bg-pink hover:text-white">
            Start for free <ArrowRight className="size-5" />
          </Link>
          <Link href="/docs" className="text-lg text-white hover:text-pink">
            Read the documentation
          </Link>
        </div>
      </div>
    </section>
  );
}
