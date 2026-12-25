"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, Loader2, X } from "lucide-react";
import { formatUsd, toUsd, yearlyPriceMicro, type PaidPlanId } from "@codaq/core";
import { cn, LogoMark } from "@codaq/ui";
import { usePlans } from "@/lib/plan-models";
import { useSession } from "@/components/app/session";
import { api, onboardingApi, type OnboardingStep } from "@/lib/api";

const STEPS: OnboardingStep[] = ["welcome", "profile", "heard", "role", "plan"];
const HEARD = ["Google search", "AI product", "YouTube", "X / Twitter", "LinkedIn", "Instagram / Facebook", "TikTok", "Friend / Colleague", "School", "GitHub", "Podcast", "Newsletter", "Other"];
const ROLES = ["Developer", "Product Manager", "Startup Founder", "Business Owner", "Data Scientist / Analyst", "Designer", "Marketing and Sales", "Business Operations", "Student", "Educator / Teacher", "Agency / Freelancer", "Other"];

interface Draft {
  step: OnboardingStep;
  firstName: string;
  lastName: string;
  username: string;
  heardFrom: string;
  role: string;
}
const DRAFT_KEY = "codaq:onboarding";

const next = (s: OnboardingStep): OnboardingStep => STEPS[Math.min(STEPS.indexOf(s) + 1, STEPS.length - 1)]!;
const prev = (s: OnboardingStep): OnboardingStep => STEPS[Math.max(STEPS.indexOf(s) - 1, 0)]!;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 24);

export default function OnboardingPage() {
  const { me, refresh } = useSession();
  const router = useRouter();
  const [d, setD] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<Partial<Draft> | null>(null);
  // Set once the last step is saved, so the session refresh that follows doesn't
  // send the screen back to "welcome" while we navigate away.
  const finished = useRef(false);

  // Resume: the furthest of what the server saved and what this device saved.
  useEffect(() => {
    if (finished.current) return;
    // Already finished (e.g. opened /onboarding again): nothing to ask.
    if (me.onboardingStep === "done" && me.onboardedAt) return void router.replace("/home");
    let local: Partial<Draft> = {};
    try {
      local = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "{}");
    } catch {
      /* ignore */
    }
    const serverStep = me.onboardingStep && me.onboardingStep !== "done" ? next(me.onboardingStep) : "welcome";
    const localStep = local.step && STEPS.includes(local.step) ? local.step : "welcome";
    const step = STEPS.indexOf(localStep) > STEPS.indexOf(serverStep) ? localStep : serverStep;
    const email = me.email.split("@")[0] ?? "";
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setD({
      step,
      firstName: local.firstName ?? me.firstName ?? (me.name ?? "").split(" ")[0] ?? "",
      lastName: local.lastName ?? me.lastName ?? (me.name ?? "").split(" ").slice(1).join(" "),
      username: local.username ?? me.username ?? slug(me.name || email),
      heardFrom: local.heardFrom ?? me.heardFrom ?? "",
      role: local.role ?? me.role ?? "",
    });
  }, [me, router]);

  useEffect(() => {
    if (d) localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
  }, [d]);

  /** Saves the answers and the step reached. Offline: kept on the device and retried. */
  const save = async (body: Parameters<typeof onboardingApi.save>[0]): Promise<boolean> => {
    try {
      if (pending.current) await onboardingApi.save({ step: body.step, ...pending.current });
      await onboardingApi.save(body);
      pending.current = null;
      setOffline(false);
      return true;
    } catch (e) {
      const msg = (e as Error).message;
      if ((e as { status?: number }).status === 409 || (e as { status?: number }).status === 400) {
        setError(msg);
        return false;
      }
      pending.current = { ...(pending.current ?? {}), ...body };
      setOffline(true);
      return true; // keep going; synced at the next step
    }
  };

  if (!d) return null;
  const set = (p: Partial<Draft>) => setD((x) => (x ? { ...x, ...p } : x));
  const go = async (step: OnboardingStep, answers: Partial<Draft> = {}) => {
    setSaving(true);
    setError(null);
    const ok = await save({ step: d.step, ...answers });
    setSaving(false);
    if (ok) set({ ...answers, step });
  };

  const finish = async (destination: string) => {
    setSaving(true);
    setError(null);
    const ok = await save({ step: "done", firstName: d.firstName, lastName: d.lastName, username: d.username, heardFrom: d.heardFrom, role: d.role });
    if (!ok || pending.current) {
      setSaving(false);
      setError("We couldn't save your answers. Check your connection and try again.");
      return;
    }
    finished.current = true;
    localStorage.removeItem(DRAFT_KEY);
    if (/^https?:/.test(destination)) return void window.location.assign(destination);
    await refresh();
    router.replace(destination);
  };

  return (
    <div className="min-h-dvh bg-obsidian">
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-6 pt-8 pb-6">
        <div className="relative flex h-12 items-center justify-center">
          {d.step !== "welcome" && (
            <button type="button" aria-label="Back" onClick={() => set({ step: prev(d.step) })} className="btn-ghost absolute left-0 p-2">
              <ChevronLeft className="size-5" />
            </button>
          )}
          <LogoMark className="size-9" glow={false} />
          <ProgressDots step={d.step} />
        </div>
        {offline && <p className="mt-3 rounded-lg bg-warning/10 px-3 py-2 text-center text-xs text-warning">You&apos;re offline. Your answers are saved on this device and will sync when you&apos;re back.</p>}
        {error && <p className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-center text-xs text-danger">{error}</p>}

        {d.step === "welcome" && (
          <Screen title={<>Welcome to Codaq!<br />Let&apos;s get started…</>} cta={{ label: "Continue", onClick: () => void go("profile"), busy: saving }}>
            <p className="mt-6 text-center text-[15px] text-slate">A few quick questions so Codaq fits the way you work. It takes under a minute.</p>
          </Screen>
        )}

        {d.step === "profile" && <ProfileStep d={d} set={set} busy={saving} onContinue={() => void go("heard", { firstName: d.firstName.trim(), lastName: d.lastName.trim(), username: d.username })} />}

        {d.step === "heard" && (
          <Screen title="How did you hear about Codaq?">
            <Chips options={HEARD} value={d.heardFrom} onPick={(v) => void go("role", { heardFrom: v })} disabled={saving} />
          </Screen>
        )}

        {d.step === "role" && (
          <Screen title="What best describes you?">
            <Chips options={ROLES} value={d.role} onPick={(v) => void go("plan", { role: v })} disabled={saving} />
          </Screen>
        )}

        {d.step === "plan" && <PlanStep busy={saving} onFree={() => void finish("/home")} onPaid={(path) => void finish(path)} />}
      </div>
    </div>
  );
}

function ProgressDots({ step }: { step: OnboardingStep }) {
  const i = STEPS.indexOf(step);
  return (
    <div className="absolute right-0 flex gap-1.5" aria-label={`Step ${i + 1} of ${STEPS.length}`}>
      {STEPS.map((s, n) => (
        <span key={s} className={cn("h-1.5 rounded-full transition-all", n <= i ? "w-4 bg-pink" : "w-1.5 bg-line")} />
      ))}
    </div>
  );
}

function Screen({ title, children, cta }: { title: React.ReactNode; children?: React.ReactNode; cta?: { label: string; onClick: () => void; busy?: boolean; disabled?: boolean } }) {
  return (
    <div className="flex flex-1 flex-col">
      <h1 className="mt-8 text-center text-[2rem] leading-[1.15] font-semibold tracking-tight text-white">{title}</h1>
      <div className="mt-8 flex-1">{children}</div>
      {cta && (
        <button type="button" disabled={cta.disabled || cta.busy} onClick={cta.onClick} className="mt-8 flex w-full items-center justify-center gap-2 rounded-xl bg-pink py-3.5 text-base font-semibold text-white transition hover:bg-pink-600 disabled:opacity-50">
          {cta.busy && <Loader2 className="size-4 animate-spin" />} {cta.label}
        </button>
      )}
    </div>
  );
}

function Chips({ options, value, onPick, disabled }: { options: string[]; value: string; onPick: (v: string) => void; disabled?: boolean }) {
  return (
    <div className="flex flex-wrap gap-2.5" role="listbox" aria-label="Choose one">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          role="option"
          aria-selected={value === o}
          disabled={disabled}
          onClick={() => onPick(o)}
          className={cn(
            "rounded-xl border px-4 py-3 text-[15px] transition disabled:opacity-60",
            value === o ? "border-pink bg-pink/10 text-white" : "border-transparent bg-charcoal-2 text-slate-2 hover:border-line hover:text-white",
          )}
        >
          {o}
        </button>
      ))}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm text-slate">{label}</span>
      {children}
    </label>
  );
}
const input = "block w-full rounded-xl border border-transparent bg-charcoal-2 px-4 py-3 text-base text-white outline-none transition focus:border-pink/60";

function ProfileStep({ d, set, busy, onContinue }: { d: Draft; set: (p: Partial<Draft>) => void; busy: boolean; onContinue: () => void }) {
  const [check, setCheck] = useState<{ u: string; available: boolean; reason?: string } | null>(null);
  useEffect(() => {
    const u = d.username;
    if (!u) return;
    const t = setTimeout(() => {
      onboardingApi
        .usernameAvailable(u)
        .then((r) => setCheck({ u, ...r }))
        .catch(() => setCheck(null));
    }, 350);
    return () => clearTimeout(t);
  }, [d.username]);
  const status = check && check.u === d.username ? check : null;
  const ok = d.firstName.trim().length > 0 && /^[a-z0-9][a-z0-9_-]{1,28}[a-z0-9]$/.test(d.username) && status?.available === true;
  return (
    <Screen title="Let's set up your account" cta={{ label: "Continue", onClick: onContinue, busy, disabled: !ok }}>
      <div className="space-y-4">
        <Field label="First name">
          <input className={input} autoComplete="given-name" maxLength={40} value={d.firstName} onChange={(e) => set({ firstName: e.target.value })} />
        </Field>
        <Field label="Last name">
          <input className={input} autoComplete="family-name" maxLength={40} value={d.lastName} onChange={(e) => set({ lastName: e.target.value })} />
        </Field>
        <Field label="Username">
          <div className="relative">
            <span className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-slate">@</span>
            <input
              className={cn(input, "pr-28 pl-8")}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              maxLength={30}
              value={d.username}
              onChange={(e) => set({ username: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "") })}
            />
            <span className="absolute top-1/2 right-4 -translate-y-1/2 text-sm">
              {!d.username ? null : !status ? (
                <Loader2 className="size-4 animate-spin text-slate" />
              ) : status.available ? (
                <span className="inline-flex items-center gap-1 text-success">
                  <Check className="size-4" /> Available
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-danger">
                  <X className="size-4" /> {status.reason ? "Invalid" : "Taken"}
                </span>
              )}
            </span>
          </div>
          {status?.reason && <span className="mt-1 block text-xs text-slate">{status.reason}</span>}
        </Field>
      </div>
    </Screen>
  );
}

const OFFER: { id: PaidPlanId; perks: string[] }[] = [
  { id: "PRO", perks: ["The Codaq agent builds your apps", "Remove the \"Made with Codaq\" badge", "Up to 5 extra workspaces"] },
  { id: "SCALE", perks: ["Codaq Fast and Codaq Pro modes", "Invite up to 5 collaborators per workspace", "Boost agent: 4 tasks at once, bigger builds", "Up to 20 extra workspaces"] },
];

function PlanStep({ busy, onFree, onPaid }: { busy: boolean; onFree: () => void; onPaid: (path: string) => void }) {
  const plans = usePlans();
  const [yearly, setYearly] = useState(false);
  const [paying, setPaying] = useState<PaidPlanId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const select = async (id: PaidPlanId) => {
    setPaying(id);
    setError(null);
    try {
      const r = await api<{ url: string }>("/billing/checkout", { body: { plan: id, interval: yearly ? "year" : "month" } });
      onPaid(r.url); // onboarding is completed first, then Bachs checkout opens
    } catch (e) {
      setError((e as Error).message);
      setPaying(null);
    }
  };
  return (
    <div className="flex flex-1 flex-col pt-6">
      <h1 className="text-2xl font-semibold tracking-tight text-white">Welcome to Codaq!</h1>
      <p className="mt-1.5 text-[15px] text-slate">Free includes AI chat. Choose a plan to have the Codaq agent build your apps.</p>
      <div className="mt-4 flex justify-end">
        <div className="inline-flex rounded-xl bg-charcoal-2 p-1" role="tablist" aria-label="Billing period">
          {[
            { y: false, label: "Monthly" },
            { y: true, label: "Yearly" },
          ].map((o) => (
            <button key={o.label} type="button" role="tab" aria-selected={yearly === o.y} onClick={() => setYearly(o.y)} className={cn("rounded-lg px-4 py-1.5 text-sm transition", yearly === o.y ? "bg-charcoal text-white shadow" : "text-slate")}>
              {o.label}
              {o.y && <span className="ml-1.5 text-xs text-pink">10% off</span>}
            </button>
          ))}
        </div>
      </div>
      {error && <p className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
      <div className="mt-4 space-y-4">
        {OFFER.map(({ id, perks }, i) => {
          const plan = plans[id];
          const price = yearly ? toUsd(yearlyPriceMicro(plan.priceMicro)) : toUsd(plan.priceMicro);
          return (
            <div key={id} className={cn("rounded-2xl border p-5", i === 0 ? "border-pink/60 bg-pink/[0.06]" : "border-line bg-charcoal")}>
              <h2 className="flex items-center gap-2 text-2xl font-semibold text-white">
                {plan.name}
              </h2>
              <p className="mt-1 text-slate-2">
                ${price} / {yearly ? "year" : "month"}
                {yearly && <span className="ml-2 text-xs text-slate">(${(price / 12).toFixed(2)}/mo)</span>}
              </p>
              <p className="mt-3 text-sm text-slate-2">{formatUsd(plan.creditsMicro)} of AI credit every month{yearly ? ", the full year added when you pay" : ""}.</p>
              <ul className="mt-3 space-y-2 text-sm text-slate-2">
                {perks.map((p) => (
                  <li key={p} className="flex gap-2">
                    <Check className="mt-0.5 size-4 shrink-0 text-pink" /> {p}
                  </li>
                ))}
              </ul>
              <button type="button" disabled={paying !== null || busy} onClick={() => void select(id)} className={cn("mt-4 flex w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-semibold transition disabled:opacity-60", i === 0 ? "bg-pink text-white hover:bg-pink-600" : "border border-line text-white hover:bg-white/[0.04]")}>
                {paying === id && <Loader2 className="size-4 animate-spin" />} Select {plan.name}
              </button>
            </div>
          );
        })}
      </div>
      <p className="mt-6 text-sm text-slate">Or, continue for free and upgrade anytime.</p>
      <button type="button" disabled={busy || paying !== null} onClick={onFree} className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl border border-line py-3 text-sm font-medium text-white hover:bg-white/[0.04] disabled:opacity-60">
        {busy && <Loader2 className="size-4 animate-spin" />} Start building
      </button>
    </div>
  );
}
