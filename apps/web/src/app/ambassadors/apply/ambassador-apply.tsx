"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { cn } from "@codaq/ui";
import { api, ApiError } from "@/lib/api";
import { idToken } from "@/lib/auth";

interface Application {
  status: "pending" | "approved" | "rejected";
  createdAt: string;
}
interface Info {
  prefill: { email: string; username: string | null; fullName: string };
  application: Application | null;
}

const ROLES = [
  ["developer", "Developer"],
  ["designer", "Designer"],
  ["founder", "Founder"],
  ["student", "Student"],
  ["creator", "Content creator"],
  ["other", "Something else"],
] as const;
const HOURS = ["1-2", "3-5", "6-10", "10+"] as const;
const field = "mt-1.5 block w-full rounded-xl border border-line bg-obsidian px-3.5 py-2.5 text-sm text-white outline-none placeholder:text-slate/70 focus:border-pink/70";

/** Ambassador application: signed-in people get their email, username and name filled in. */
export function AmbassadorApply() {
  // This component lives on its own page (/ambassadors/apply): signed-in people see the form at once.
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [form, setForm] = useState({ fullName: "", country: "", role: "developer", building: "", goals: "", howCodaqHelps: "", whyAmbassador: "", community: "", hoursPerWeek: "3-5", links: "", agree: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [emailed, setEmailed] = useState(false);
  // The form only opens after "Apply now", and only for signed-in Codaq accounts.
  const [applying, setApplying] = useState(false);
  const router = useRouter();

  useEffect(() => {
    void idToken()
      .catch(() => null)
      .then(async (t) => {
        setSignedIn(Boolean(t));
        // Back from sign-in (?apply=1): open the form straight away.
        if (t) setApplying(true);
        if (!t) return;
        const r = await api<Info>("/community/ambassador").catch(() => null);
        if (r) {
          setInfo(r);
          setForm((f) => ({ ...f, fullName: f.fullName || r.prefill.fullName }));
        }
      });
  }, []);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const links = form.links.split(/[\s,]+/).map((l) => l.trim()).filter(Boolean).map((l) => (/^https?:\/\//.test(l) ? l : `https://${l}`));
    setBusy(true);
    try {
      const r = await api<{ emailed?: boolean }>("/community/ambassador", { body: { ...form, community: form.community || undefined, links } });
      setEmailed(Boolean(r.emailed));
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message.replace(/^.*?: /, "") : "That didn't send. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const box = "card p-6 sm:p-8";
  if (signedIn === null) return <div className={cn(box, "flex min-h-64 items-center justify-center")}><Loader2 className="size-5 animate-spin text-slate" /></div>;
  const status = done ? "pending" : info?.application?.status;
  const start = () => {
    if (signedIn) return setApplying(true);
    router.push(`/login?members=1&next=${encodeURIComponent("/ambassadors/apply")}`);
  };
  if (status === "pending" || status === "approved")
    return (
      <div className={cn(box, "text-center")}>
        <CheckCircle2 className="mx-auto size-10 text-success" />
        <h3 className="mt-4 text-xl font-semibold text-white">{status === "approved" ? "You're a Codaq Ambassador!" : "Thank you for applying!"}</h3>
        <p className="mt-2 text-slate">
          {status === "approved" ? "Welcome aboard. Check your email or the Ambassadors page for next steps." : `We're so happy you want to join us. ${emailed ? "We've emailed you a confirmation, and o" : "O"}ur team will get back to you soon.`}
        </p>
      </div>
    );

  if (!applying && status !== "rejected")
    return (
      <div className={cn(box, "text-center")}>
        <h3 className="text-xl font-semibold text-white">Ready to apply?</h3>
        <p className="mx-auto mt-2 max-w-md text-slate">
          {signedIn ? "We'll fill in your email and username from your Codaq account." : "Sign in with your Codaq account and we'll fill in your email and username for you."}
        </p>
        <button type="button" onClick={start} className="btn-primary mt-6 px-6 py-3">
          Apply now
        </button>
      </div>
    );
  return (
    <form onSubmit={(e) => void submit(e)} className={cn(box, "space-y-4")}>
      <h3 className="text-xl font-semibold text-white">{status === "rejected" ? "Apply again" : "Apply to become an Ambassador"}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm text-slate-2">Email<input value={info?.prefill.email ?? ""} readOnly className={cn(field, "opacity-70")} /></label>
        <label className="block text-sm text-slate-2">Username<input value={info?.prefill.username ? `@${info.prefill.username}` : "—"} readOnly className={cn(field, "opacity-70")} /></label>
        <label className="block text-sm text-slate-2">Full name<input required minLength={2} maxLength={80} value={form.fullName} onChange={set("fullName")} className={field} /></label>
        <label className="block text-sm text-slate-2">Country<input required minLength={2} maxLength={60} value={form.country} onChange={set("country")} placeholder="e.g. Nigeria" className={field} /></label>
        <label className="block text-sm text-slate-2">You are a…<select value={form.role} onChange={set("role")} className={field}>{ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="block text-sm text-slate-2">Time you can give each week<select value={form.hoursPerWeek} onChange={set("hoursPerWeek")} className={field}>{HOURS.map((h) => <option key={h} value={h}>{h} hours</option>)}</select></label>
      </div>
      <label className="block text-sm text-slate-2">What are you building?<textarea required minLength={20} maxLength={1500} rows={3} value={form.building} onChange={set("building")} placeholder="Tell us about your app, project or idea." className={field} /></label>
      <label className="block text-sm text-slate-2">What do you hope to achieve?<textarea required minLength={20} maxLength={1500} rows={3} value={form.goals} onChange={set("goals")} placeholder="Your goals for the next few months." className={field} /></label>
      <label className="block text-sm text-slate-2">How can Codaq help you?<textarea required minLength={10} maxLength={1500} rows={2} value={form.howCodaqHelps} onChange={set("howCodaqHelps")} className={field} /></label>
      <label className="block text-sm text-slate-2">Why do you want to be a Codaq Ambassador?<textarea required minLength={20} maxLength={1500} rows={3} value={form.whyAmbassador} onChange={set("whyAmbassador")} placeholder="How would you help others and grow the community?" className={field} /></label>
      <label className="block text-sm text-slate-2">Your community or audience (optional)<textarea maxLength={600} rows={2} value={form.community} onChange={set("community")} placeholder="e.g. tech club at my university (200 members), 3k followers on X" className={field} /></label>
      <label className="block text-sm text-slate-2">Links (optional)<input value={form.links} onChange={set("links")} placeholder="Portfolio, GitHub, X, LinkedIn… (separate with spaces)" className={field} /></label>
      <label className="flex items-start gap-2.5 text-sm text-slate-2">
        <input type="checkbox" required checked={form.agree} onChange={(e) => setForm((f) => ({ ...f, agree: e.target.checked }))} className="mt-1" />
        I&apos;ll represent Codaq kindly and honestly, and I agree Codaq may contact me about the program.
      </label>
      {error && <p className="rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-[#ffb3c1]">{error}</p>}
      <button type="submit" disabled={busy} className="btn-primary w-full py-3 disabled:opacity-50">
        {busy ? <Loader2 className="size-4 animate-spin" /> : null} Send my application
      </button>
    </form>
  );
}
