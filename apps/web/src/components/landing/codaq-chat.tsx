import { DecorativeImage } from "./decorative-image";
import { User } from "lucide-react";
import { LogoMark } from "@codaq/ui";
import { StoreMock } from "./store-mock";

/**
 * The "Codaq Chat" demo — one compact composite (not a long chat log): a short exchange and the
 * real rendered result in a browser frame. Every image sits on a branded gradient, so on a slow
 * or failed network the section still looks designed instead of showing blank gaps.
 */

function CodaqAvatar() {
  return (
    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-black/60 ring-1 ring-pink/50">
      <LogoMark className="size-3.5" glow={false} />
    </span>
  );
}

function Bubble({ who, time, children }: { who: "You" | "Codaq.ai"; time: string; children: React.ReactNode }) {
  const you = who === "You";
  return (
    <div className={`flex items-start gap-2 ${you ? "flex-row-reverse" : ""}`}>
      {you ? (
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-white/90 text-[#0B0B0E]">
          <User className="size-3.5" strokeWidth={2.2} />
        </span>
      ) : (
        <CodaqAvatar />
      )}
      <div className={`min-w-0 max-w-[82%] ${you ? "items-end text-right" : ""} flex flex-col`}>
        <span className="mb-0.5 px-0.5 text-[10px] text-white/50">
          {who} <span className="opacity-60">· {time}</span>
        </span>
        <div
          className={`rounded-2xl border px-3 py-2 text-[13px] leading-snug backdrop-blur-md ${
            you ? "rounded-tr-sm border-white/15 bg-white/15 text-white" : "rounded-tl-sm border-white/10 bg-black/50 text-white/90"
          }`}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

export function CodaqChat() {
  return (
    <article
      data-reveal
      className="keep-dark relative isolate overflow-hidden rounded-[28px] bg-[linear-gradient(135deg,#1a0b22_0%,#2a0b2e_45%,#120a1e_100%)] text-white"
    >
      {/* Photo is an enhancement over the gradient base — if it fails to load, the gradient shows. */}
      <DecorativeImage src="/images/chat-collaboration.webp" alt="" aria-hidden fill sizes="(min-width: 1152px) 1152px, 100vw" className="-z-10 object-cover opacity-45" />
      <div aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-br from-black/85 via-black/70 to-black/45" />
      <div aria-hidden className="absolute -top-16 -right-8 -z-10 h-56 w-56 rounded-full bg-[radial-gradient(circle,rgba(255,19,240,0.3),transparent_70%)] blur-xl" />

      <div className="grid items-center gap-7 p-6 sm:p-9 lg:grid-cols-[0.82fr_1.18fr] lg:gap-10">
        <div className="max-w-sm">
          <p className="font-mono text-xs tracking-[0.22em] uppercase opacity-80">Codaq Chat</p>
          <h3 className="mt-3 text-[1.8rem] leading-[1.1] font-medium tracking-tight sm:text-4xl">Ask, and it gets built</h3>
          <p className="mt-3 text-sm leading-relaxed text-white/75 sm:text-base">Describe it in plain words. Codaq writes the code and shows you the finished app, right in the chat.</p>
        </div>

        {/* Compact exchange: one request, the live result, one confirmation. */}
        <div className="mx-auto flex w-full max-w-sm flex-col gap-2.5">
          <Bubble who="You" time="10:24">
            Build an online store for my clothing brand.
          </Bubble>
          <Bubble who="Codaq.ai" time="10:25">
            Done. Here&apos;s your store, live:
          </Bubble>

          <div className="ml-8 overflow-hidden rounded-xl bg-white shadow-[0_22px_50px_-16px_rgba(0,0,0,0.8)] ring-1 ring-white/15">
            <div className="flex items-center gap-1.5 border-b border-white/10 bg-[#1b1b22] px-3 py-1.5">
              <span className="size-1.5 rounded-full bg-[#ff5f57]" />
              <span className="size-1.5 rounded-full bg-[#febc2e]" />
              <span className="size-1.5 rounded-full bg-[#28c840]" />
              <span className="ml-1.5 truncate rounded bg-black/40 px-1.5 py-0.5 font-mono text-[9px] text-white/55">maison-noir.codaq.app</span>
            </div>
            <div className="aspect-[4/3]">
              <StoreMock />
            </div>
          </div>

          <Bubble who="Codaq.ai" time="10:26">
            Published. Change anything just by asking.
          </Bubble>
        </div>
      </div>
    </article>
  );
}
