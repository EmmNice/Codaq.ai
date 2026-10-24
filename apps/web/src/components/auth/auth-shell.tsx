import Link from "next/link";
import { Check, Code2, Eye, Rocket, ShieldCheck, Sparkles } from "lucide-react";
import { Logo } from "@codaq/ui";

/**
 * Auth layout used by log in, sign up and password reset: the form on the left, a product
 * showcase on the right (desktop). On phones the form sits on a soft brand glow.
 */
export function AuthShell({
  title,
  subtitle,
  children,
  footer,
  top,
}: {
  title: string;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** Small element above the title (e.g. a "Back" link). */
  top?: React.ReactNode;
}) {
  return (
    <div className="grid min-h-dvh bg-obsidian lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="relative flex flex-col overflow-hidden px-6 py-6 sm:px-12 sm:py-8">
        {/* Phone/tablet: brand glow behind the form. */}
        <div aria-hidden className="pointer-events-none absolute -top-40 left-1/2 size-[36rem] -translate-x-1/2 rounded-full bg-pink/20 blur-[120px] lg:hidden" />
        <div aria-hidden className="grid-bg pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_at_top,black,transparent_70%)] lg:hidden" />

        <Link href="/" aria-label="Codaq home" className="relative w-fit">
          <Logo markClassName="size-7" textClassName="text-xl" />
        </Link>

        <div className="relative mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-10">
          {top && <div className="mb-6">{top}</div>}
          <h1 className="text-[1.75rem] leading-tight font-semibold tracking-tight text-white sm:text-3xl">{title}</h1>
          {subtitle && <p className="mt-2 text-[15px] leading-relaxed text-slate">{subtitle}</p>}
          <div className="mt-8">{children}</div>
          {footer && <div className="mt-8 text-center text-sm text-slate">{footer}</div>}
        </div>

        <div className="relative flex flex-wrap items-center justify-between gap-3 text-xs text-slate">
          <p>© {new Date().getFullYear()} Codaq</p>
          <p className="inline-flex items-center gap-1.5">
            <ShieldCheck className="size-3.5 text-success" /> Encrypted sign-in · optional two-factor
          </p>
        </div>
      </div>

      <Showcase />
    </div>
  );
}

function Showcase() {
  const steps = [
    { icon: Sparkles, text: "Planning a coffee shop site with ordering" },
    { icon: Code2, text: "Writing 14 files · React + Tailwind" },
    { icon: Eye, text: "Checked in a real browser · desktop & phone" },
    { icon: Rocket, text: "Ready to publish" },
  ];
  return (
    <div className="relative hidden overflow-hidden border-l border-line-soft bg-charcoal lg:flex lg:flex-col lg:justify-center lg:px-14 xl:px-20">
      <div aria-hidden className="grid-bg absolute inset-0 opacity-70" />
      <div aria-hidden className="absolute top-1/4 -right-32 size-[34rem] rounded-full bg-pink/25 blur-[140px]" />
      <div aria-hidden className="absolute -bottom-40 left-0 size-[26rem] rounded-full bg-[#5b2bff]/20 blur-[140px]" />

      <div className="relative max-w-xl">
        <p className="eyebrow">Codaq.ai</p>
        <p className="mt-4 text-4xl leading-[1.15] font-semibold tracking-tight text-white xl:text-[2.75rem]">
          Describe it. <span className="text-gradient-pink">Watch it run.</span> Ship it.
        </p>
        <p className="mt-4 max-w-md text-[15px] leading-relaxed text-slate-2">
          An AI engineer that plans, writes, tests and deploys full-stack apps — and you stay in control of every step.
        </p>

        <div className="mt-10 rounded-2xl border border-line bg-obsidian/80 p-5 shadow-2xl shadow-black/50 backdrop-blur">
          <div className="flex items-center gap-2 border-b border-line-soft pb-4">
            <span className="size-2.5 rounded-full bg-[#ff5f57]" />
            <span className="size-2.5 rounded-full bg-[#febc2e]" />
            <span className="size-2.5 rounded-full bg-[#28c840]" />
            <span className="ml-3 font-mono text-xs text-slate">workspace · brew-house</span>
          </div>
          <div className="mt-4 rounded-xl border border-line-soft bg-charcoal px-4 py-3 text-sm text-white">
            Build a landing page for my coffee shop with a menu and online ordering<span className="ml-0.5 inline-block h-4 w-[2px] translate-y-0.5 animate-caret bg-pink" />
          </div>
          <ul className="mt-4 space-y-2.5">
            {steps.map((s, i) => (
              <li key={s.text} className="flex items-center gap-3 text-sm">
                <span className={i === steps.length - 1 ? "flex size-6 items-center justify-center rounded-full bg-pink/20 text-pink" : "flex size-6 items-center justify-center rounded-full bg-success/15 text-success"}>
                  {i === steps.length - 1 ? <s.icon className="size-3.5" /> : <Check className="size-3.5" />}
                </span>
                <span className={i === steps.length - 1 ? "text-white" : "text-slate-2"}>{s.text}</span>
              </li>
            ))}
          </ul>
        </div>

        <ul className="mt-8 grid grid-cols-3 gap-4 text-sm">
          {[
            ["Live preview", "while the code is written"],
            ["Every change", "saved as a version"],
            ["Your code", "export or deploy anywhere"],
          ].map(([a, b]) => (
            <li key={a}>
              <p className="font-medium text-white">{a}</p>
              <p className="text-xs text-slate">{b}</p>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Divider with a centered label, e.g. "or". */
export function AuthDivider({ label }: { label: string }) {
  return (
    <div className="my-6 flex items-center gap-3 text-xs text-slate">
      <span className="h-px flex-1 bg-line" />
      {label}
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}
