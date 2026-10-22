"use client";

import { useRouter } from "next/navigation";
import { PromptBox } from "@/components/prompt/prompt-box";
import { savePendingPrompt } from "@/lib/pending-prompt";

export function Hero() {
  const router = useRouter();

  return (
    <section className="relative isolate overflow-hidden pt-36 pb-24 sm:pt-44 sm:pb-32">
      {/* Ambient background */}
      <div aria-hidden className="grid-bg absolute inset-0 -z-10 [mask-image:radial-gradient(ellipse_at_top,black_30%,transparent_70%)]" />
      <div
        aria-hidden
        className="absolute top-[-18rem] left-1/2 -z-10 h-[36rem] w-[60rem] -translate-x-1/2 rounded-full bg-pink/25 blur-[140px]"
      />
      <div aria-hidden className="absolute top-40 left-[8%] -z-10 size-72 rounded-full bg-pink-600/10 blur-[100px]" />

      <div className="mx-auto max-w-4xl px-5 text-center">
        <a
          href="#pricing"
          className="mx-auto mb-8 inline-flex items-center gap-2 rounded-full border border-line bg-charcoal/70 py-1 pr-3 pl-1 text-xs text-slate-2 transition hover:border-pink/50"
        >
          <span className="rounded-full bg-pink px-2 py-0.5 text-[0.65rem] font-bold text-white">NEW</span>
          Start free with $5 in AI credits — no card required
        </a>

        <h1 className="text-5xl font-bold tracking-tight text-balance text-white sm:text-6xl lg:text-7xl">
          What will you <span className="text-gradient-pink">build</span> today?
        </h1>
        <p className="mx-auto mt-6 max-w-2xl text-lg text-pretty text-slate sm:text-xl">
          Turn ideas into deployed cloud apps in seconds. Describe it, watch Codaq write the code, then publish it
          with one click.
        </p>

        <div className="mx-auto mt-10 max-w-3xl">
          <PromptBox
            onSubmit={({ prompt, model, category }) => {
              savePendingPrompt({ prompt, model, category });
              router.push("/signup?intent=build");
            }}
          />
        </div>
      </div>
    </section>
  );
}
