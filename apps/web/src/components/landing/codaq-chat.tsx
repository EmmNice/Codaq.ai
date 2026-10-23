import Image from "next/image";
import { LogoMark } from "@codaq/ui";

/**
 * The "Codaq Chat" demo: a real conversation that produces a real rendered site. A warm lifestyle
 * backdrop, glassy chat bubbles with avatars and timestamps, and a floating browser-framed result
 * (an actual Codaq-rendered coffee site) — so it reads as a genuine product moment, not boxes on a photo.
 */

function YouAvatar() {
  return (
    <span className="grid size-7 shrink-0 place-items-center rounded-full bg-gradient-to-br from-white/90 to-white/60 text-[11px] font-semibold text-[#0B0B0E] ring-1 ring-white/30">
      You
    </span>
  );
}

function CodaqAvatar() {
  return (
    <span className="grid size-7 shrink-0 place-items-center rounded-full bg-black/60 ring-1 ring-pink/50">
      <LogoMark className="size-4" glow={false} />
    </span>
  );
}

function Bubble({ who, time, children }: { who: "You" | "Codaq.ai"; time: string; children: React.ReactNode }) {
  const you = who === "You";
  return (
    <div className={`flex items-start gap-2.5 ${you ? "flex-row-reverse" : ""}`}>
      {you ? <YouAvatar /> : <CodaqAvatar />}
      <div className={`min-w-0 max-w-[80%] ${you ? "items-end text-right" : ""} flex flex-col`}>
        <span className="mb-1 px-1 text-[11px] text-white/55">
          {who} <span className="opacity-60">· {time}</span>
        </span>
        <div
          className={`rounded-2xl border px-3.5 py-2.5 text-[13.5px] leading-snug backdrop-blur-md sm:text-sm ${
            you ? "rounded-tr-sm border-white/15 bg-white/15 text-white" : "rounded-tl-sm border-white/10 bg-black/45 text-white/90"
          }`}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/** A browser frame showing an actual Codaq-rendered site — the "result" of the conversation. */
function ResultCard() {
  return (
    <div className="ml-10 w-[85%] max-w-[22rem] overflow-hidden rounded-xl bg-[#14141a] shadow-[0_28px_60px_-18px_rgba(0,0,0,0.75)] ring-1 ring-white/15">
      <div className="flex items-center gap-2 border-b border-white/10 bg-[#1b1b22] px-3 py-2">
        <span className="size-2 rounded-full bg-[#ff5f57]" />
        <span className="size-2 rounded-full bg-[#febc2e]" />
        <span className="size-2 rounded-full bg-[#28c840]" />
        <span className="ml-2 truncate rounded-md bg-black/40 px-2 py-0.5 font-mono text-[10px] text-white/55">ember-oak.codaq.app</span>
      </div>
      <Image
        src="/images/templates/coffee-landing.jpg"
        alt="The coffee-shop website Codaq generated: Ember & Oak"
        width={1200}
        height={900}
        sizes="(min-width: 640px) 352px, 85vw"
        className="h-auto w-full object-cover object-top"
      />
    </div>
  );
}

export function CodaqChat() {
  return (
    <article data-reveal className="relative overflow-hidden rounded-[28px] text-white">
      <Image
        src="/images/chat-collaboration.jpg"
        alt="Someone building their app with Codaq"
        fill
        sizes="(min-width: 1152px) 1152px, 100vw"
        className="object-cover"
        priority={false}
      />
      {/* Warm, deep gradient + a soft brand glow so the floating UI reads clearly over the photo. */}
      <div className="absolute inset-0 bg-gradient-to-br from-black/92 via-black/75 to-black/45" />
      <div aria-hidden className="absolute -top-20 -right-10 h-72 w-72 rounded-full bg-[radial-gradient(circle,rgba(255,19,240,0.28),transparent_70%)] blur-xl" />

      <div className="relative grid items-center gap-10 p-7 sm:p-10 lg:grid-cols-[0.72fr_1.28fr]">
        <div className="max-w-md">
          <p className="font-mono text-xs tracking-[0.22em] uppercase opacity-80">Codaq Chat</p>
          <h3 className="mt-4 text-3xl leading-[1.1] font-medium tracking-tight sm:text-[2.6rem]">Ask, and it gets built</h3>
          <p className="mt-4 text-base leading-relaxed text-white/80 sm:text-lg">
            Describe what you want in your own words. Codaq plans the work, writes the code, and shows you the finished app — right there in the chat.
          </p>
        </div>

        <div className="ml-auto flex w-full max-w-md flex-col gap-4">
          <Bubble who="You" time="10:24">
            Build a simple website for my coffee roastery — home, menu, about and contact. Clean and modern.
          </Bubble>
          <Bubble who="Codaq.ai" time="10:25">
            Got it. Here&apos;s your site, live:
          </Bubble>
          <ResultCard />
          <Bubble who="You" time="10:26">
            Looks great. Make the menu show real beans and prices.
          </Bubble>
          <Bubble who="Codaq.ai" time="10:26">
            Done — the menu now lists your single-origin beans with prices. Publish it whenever you&apos;re ready.
          </Bubble>
        </div>
      </div>
    </article>
  );
}
