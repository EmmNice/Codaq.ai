import { MessageSquareText, Rocket, Wand2 } from "lucide-react";

const STEPS = [
  {
    icon: MessageSquareText,
    title: "Describe it",
    body: "Tell Codaq what you want in plain English — an idea, a screenshot, or a detailed spec.",
  },
  {
    icon: Wand2,
    title: "Build it",
    body: "The agent plans the app, writes every file, runs it, and fixes its own errors while you watch.",
  },
  {
    icon: Rocket,
    title: "Publish it",
    body: "One click puts it on a secure live URL. Keep iterating — every change is a new version.",
  },
];

export function HowItWorks() {
  return (
    <section className="relative py-24 sm:py-28">
      <div className="mx-auto max-w-7xl px-5 lg:px-8">
        <div data-reveal className="mx-auto max-w-2xl text-center">
          <p className="eyebrow">How it works</p>
          <h2 className="mt-4 text-4xl font-bold tracking-tight text-white sm:text-5xl">
            From idea to live app in three steps
          </h2>
        </div>
        <ol className="relative mt-16 grid gap-6 md:grid-cols-3">
          <div
            aria-hidden
            className="absolute top-8 right-[16%] left-[16%] hidden h-px bg-gradient-to-r from-transparent via-pink/50 to-transparent md:block"
          />
          {STEPS.map(({ icon: Icon, title, body }, i) => (
            <li key={title} data-reveal data-reveal-delay={i * 120} className="relative text-center">
              <div className="mx-auto flex size-16 items-center justify-center rounded-2xl border border-pink/40 bg-charcoal shadow-glow">
                <Icon className="size-7 text-pink" />
              </div>
              <p className="mt-6 font-mono text-xs text-pink">0{i + 1}</p>
              <h3 className="mt-2 text-xl font-semibold text-white">{title}</h3>
              <p className="mx-auto mt-2 max-w-xs text-sm leading-relaxed text-slate">{body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
