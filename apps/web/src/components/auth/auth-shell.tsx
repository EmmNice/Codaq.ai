"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronLeft, Mail, X } from "lucide-react";
import { LogoMark, Logo } from "@codaq/ui";
import { useTheme } from "@/lib/theme";
import { SupportAssistant } from "@/components/support/assistant";

/**
 * Auth layout (sign up, log in, verify, reset): a centered card on a soft page, like the
 * reference design. `back` shows a back arrow in the card; `onClose` an × (returns home).
 */
export function AuthShell({
  title,
  subtitle,
  children,
  footer,
  top,
  back,
}: {
  title: string;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** Small element above the title (kept for compatibility, e.g. MFA "use a different account"). */
  top?: React.ReactNode;
  back?: () => void;
}) {
  useTheme(); // keeps "system" theme in sync on these pages too
  return (
    <div className="relative flex min-h-dvh flex-col overflow-hidden bg-obsidian">
      <div aria-hidden className="pointer-events-none absolute -top-48 left-1/2 size-[42rem] -translate-x-1/2 rounded-full bg-pink/10 blur-[140px]" />
      <header className="relative flex items-center justify-between px-5 py-4 sm:px-8">
        <Link href="/" aria-label="Codaq home">
          <Logo markClassName="size-7" textClassName="text-xl" />
        </Link>
      </header>
      <main className="relative flex flex-1 items-start justify-center px-4 pt-4 pb-10 sm:items-center sm:pt-0">
        <div className="relative w-full max-w-[440px] rounded-3xl border border-line bg-charcoal px-6 pt-8 pb-6 shadow-2xl shadow-black/20 sm:px-8">
          {back ? (
            <button type="button" onClick={back} aria-label="Back" className="btn-ghost absolute top-4 left-4 p-2">
              <ChevronLeft className="size-5" />
            </button>
          ) : null}
          <Link href="/" aria-label="Close" className="btn-ghost absolute top-4 right-4 p-2">
            <X className="size-5" />
          </Link>
          <div className="flex justify-center">
            <LogoMark className="size-10" glow={false} />
          </div>
          {top && <div className="mt-4 flex justify-center">{top}</div>}
          <h1 className="mt-4 text-center text-[1.65rem] leading-tight font-semibold tracking-tight text-white">{title}</h1>
          {subtitle && <p className="mt-2 text-center text-[15px] leading-relaxed text-slate">{subtitle}</p>}
          <div className="mt-6">{children}</div>
          {footer && (
            <div className="mt-6 border-t border-line-soft pt-5 text-center text-sm text-slate">
              {footer}
              <p className="mt-3 text-xs leading-relaxed text-slate">
                By continuing you agree to Codaq&apos;s Terms of Service and Privacy Policy.
              </p>
            </div>
          )}
        </div>
      </main>
      {/* Trouble signing in is the most common support question. */}
      <SupportAssistant />
    </div>
  );
}

type Provider = "google" | "github" | "x" | "apple";
const PROVIDERS: { id: Provider; label: string }[] = [
  { id: "google", label: "Google" },
  { id: "github", label: "GitHub" },
  { id: "x", label: "X" },
  { id: "apple", label: "Apple" },
];

function ProviderIcon({ id }: { id: Provider }) {
  if (id === "github")
    return (
      <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden>
        <path d="M12 .3a12 12 0 0 0-3.8 23.38c.6.12.83-.26.83-.57v-2.04c-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.33-1.76-1.33-1.76-1.09-.74.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.5 1 .1-.78.42-1.31.76-1.61-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.14-.3-.54-1.52.1-3.18 0 0 1-.32 3.3 1.23a11.5 11.5 0 0 1 6 0C17.3 4.95 18.3 5.27 18.3 5.27c.65 1.66.24 2.88.12 3.18.77.84 1.23 1.91 1.23 3.22 0 4.61-2.81 5.62-5.48 5.92.43.37.82 1.1.82 2.22v3.29c0 .32.21.7.83.57A12 12 0 0 0 12 .3" />
      </svg>
    );
  if (id === "x")
    return (
      <svg viewBox="0 0 24 24" className="size-[18px]" fill="currentColor" aria-hidden>
        <path d="M18.9 1.15h3.68l-8.04 9.19L24 22.85h-7.4l-5.8-7.58-6.64 7.58H.48l8.6-9.83L0 1.15h7.59l5.24 6.93 6.07-6.93zm-1.29 19.5h2.04L6.48 3.24H4.3l13.31 17.41z" />
      </svg>
    );
  return (
    <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden>
      <path d="M16.37 1.43c0 1.14-.42 2.2-1.12 2.98-.84.93-2.2 1.65-3.3 1.56-.14-1.1.41-2.26 1.08-3 .76-.85 2.08-1.5 3.34-1.54zM20.5 17.1c-.55 1.27-.82 1.84-1.53 2.96-1 1.56-2.4 3.5-4.13 3.51-1.54.02-1.94-1-4.03-.99-2.1.01-2.53 1.01-4.07 1-1.73-.02-3.06-1.77-4.06-3.33C-.12 15.88-.42 10.73 1.34 8.03c1.25-1.92 3.22-3.04 5.08-3.04 1.89 0 3.08 1.04 4.64 1.04 1.52 0 2.44-1.04 4.62-1.04 1.65 0 3.4.9 4.65 2.45-4.08 2.24-3.42 8.07.17 9.66z" />
    </svg>
  );
}

/** The real Google "G" (four colours). */
function GoogleG() {
  return (
    <svg viewBox="0 0 48 48" className="size-5" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

const providerBtn =
  "flex w-full items-center justify-center gap-3 rounded-xl border border-line bg-obsidian/40 px-4 py-3 text-[15px] font-medium text-white transition hover:border-slate/50 hover:bg-white/[0.04]";

/**
 * "Continue with Google / Email / GitHub / X / Apple". Social sign-in turns on per provider once
 * its OAuth app is connected (runtime config `socialProviders`); until then the button explains it.
 */
export function AuthOptions({ onEmail, mode }: { onEmail: () => void; mode: "signup" | "login" }) {
  const [more, setMore] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const social = (id: Provider, label: string) => () =>
    setNotice(`${label} sign-in is coming soon. Use email for now; you can connect ${label} to the same account later.`);
  const list = more ? PROVIDERS : PROVIDERS.slice(0, 1);
  return (
    <div className="space-y-3">
      {list.slice(0, 1).map((p) => (
        <button key={p.id} type="button" className={providerBtn} onClick={social(p.id, p.label)}>
          <GoogleG /> Continue with {p.label}
        </button>
      ))}
      <button type="button" className={providerBtn} onClick={onEmail}>
        <Mail className="size-5" /> Continue with Email
      </button>
      {more &&
        list.slice(1).map((p) => (
          <button key={p.id} type="button" className={providerBtn} onClick={social(p.id, p.label)}>
            <ProviderIcon id={p.id} /> Continue with {p.label}
          </button>
        ))}
      {notice && <p className="rounded-lg bg-white/[0.04] px-3 py-2 text-center text-xs text-slate-2">{notice}</p>}
      <button type="button" onClick={() => setMore((v) => !v)} className="block w-full pt-1 text-center text-sm font-medium text-pink hover:underline" aria-expanded={more}>
        {more ? "View less options" : "View more options"}
      </button>
      <span className="sr-only">{mode === "signup" ? "Create an account" : "Log in"}</span>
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
