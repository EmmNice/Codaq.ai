"use client";

import { useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Alert, cn } from "@codaq/ui";
import { api } from "@/lib/api";

const TOPICS = [
  ["sales", "Sales and plans"],
  ["support", "Help with my account or a build"],
  ["billing", "Billing and refunds"],
  ["partnership", "Partnerships and press"],
  ["privacy", "Privacy and my data"],
  ["security", "Security"],
  ["legal", "Legal, copyright or abuse"],
  ["other", "Something else"],
] as const;

const field = "mt-1.5 w-full rounded-xl border border-line bg-charcoal px-3.5 py-2.5 text-sm text-white outline-none placeholder:text-slate focus:border-pink/60";

/** The contact form: sends to our support inbox. */
export function ContactForm() {
  const [form, setForm] = useState({ name: "", email: "", company: "", topic: "support", subject: "", message: "", website: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });

  if (sent) {
    return (
      <div className="card p-8 text-center">
        <CheckCircle2 className="mx-auto size-10 text-success" />
        <p className="mt-4 text-lg font-semibold text-white">Thanks, we&apos;ve got your message</p>
        <p className="mt-2 text-sm text-slate">Your reference is #{sent}. We&apos;ll reply to {form.email}.</p>
      </div>
    );
  }

  return (
    <form
      className="card space-y-4 p-6 sm:p-8"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const r = await api<{ ok: boolean; ref?: string }>("/contact", { auth: false, body: { ...form, company: form.company || undefined } });
          setSent(r.ref ?? "received");
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm text-slate-2">
          Your name
          <input required maxLength={80} autoComplete="name" value={form.name} onChange={set("name")} className={field} />
        </label>
        <label className="block text-sm text-slate-2">
          Email
          <input required type="email" maxLength={254} autoComplete="email" value={form.email} onChange={set("email")} className={field} />
        </label>
        <label className="block text-sm text-slate-2">
          Company <span className="text-slate">(optional)</span>
          <input maxLength={120} autoComplete="organization" value={form.company} onChange={set("company")} className={field} />
        </label>
        <label className="block text-sm text-slate-2">
          What&apos;s it about?
          <select value={form.topic} onChange={set("topic")} className={field}>
            {TOPICS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="block text-sm text-slate-2">
        Subject
        <input required minLength={4} maxLength={140} value={form.subject} onChange={set("subject")} className={field} />
      </label>
      <label className="block text-sm text-slate-2">
        Message
        <textarea required minLength={10} maxLength={5000} rows={6} value={form.message} onChange={set("message")} className={cn(field, "resize-y")} placeholder="Tell us how we can help. If it's about your account, include your customer ID from Settings → Profile." />
      </label>
      {/* Hidden from people; bots fill it in. */}
      <input tabIndex={-1} autoComplete="off" aria-hidden className="hidden" value={form.website} onChange={set("website")} name="website" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate">Never include passwords, API keys or card numbers. We handle your message under our privacy policy.</p>
        <button type="submit" disabled={busy} className="btn-primary px-6 py-2.5">
          {busy && <Loader2 className="size-4 animate-spin" />} Send message
        </button>
      </div>
    </form>
  );
}
