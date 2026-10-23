"use client";

import { useRouter } from "next/navigation";
import { PromptBox } from "@/components/prompt/prompt-box";
import { savePendingPrompt } from "@/lib/pending-prompt";

export function Hero() {
  const router = useRouter();

  return (
    <section className="relative isolate overflow-hidden pt-36 pb-20 sm:pt-44 sm:pb-28">
      <div aria-hidden className="absolute inset-x-0 top-0 -z-10 h-[34rem] bg-[radial-gradient(60%_60%_at_50%_0%,rgba(255,19,240,0.16),transparent_70%)]" />

      <div className="mx-auto max-w-4xl px-5 text-center">
        <p className="mb-7 font-mono text-xs tracking-[0.22em] text-slate uppercase">$5 of free credit when you sign up</p>
        <h1 className="text-5xl leading-[1.04] font-medium tracking-tight text-balance text-white sm:text-7xl">What will you build?</h1>
        <p className="mx-auto mt-6 max-w-2xl text-lg text-pretty text-slate sm:text-xl">
          Describe an app in plain words. Codaq writes the code, shows it running, and puts it online when you&apos;re ready.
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
