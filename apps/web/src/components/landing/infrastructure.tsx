import { Activity, Database, KeyRound, Server } from "lucide-react";

const SERVICES = [
  { icon: KeyRound, title: "Authentication", body: "Email, Google and GitHub sign-in for your users, ready on day one." },
  { icon: Database, title: "Database", body: "Managed tables created from your app's data model — no setup." },
  { icon: Server, title: "Hosting", body: "Global CDN, automatic SSL and custom domains for every project." },
  { icon: Activity, title: "Monitoring", body: "Requests, errors and logs for your live app in one dashboard." },
];

export function Infrastructure() {
  return (
    <section className="relative overflow-hidden py-24 sm:py-28">
      <div aria-hidden className="absolute inset-x-0 top-1/2 -z-10 h-96 -translate-y-1/2 bg-pink/5 blur-[120px]" />
      <div className="mx-auto grid max-w-7xl items-center gap-14 px-5 lg:grid-cols-2 lg:px-8">
        <div data-reveal>
          <p className="eyebrow">Full-stack infrastructure</p>
          <h2 className="mt-4 text-4xl font-bold tracking-tight text-white sm:text-5xl">
            Everything your app needs, built in.
          </h2>
          <p className="mt-5 text-lg text-slate">
            Codaq runs on AWS, so the apps you build get production-grade auth, data, hosting and monitoring without
            wiring up a single service yourself.
          </p>
          <div className="mt-8 flex flex-wrap gap-2 text-xs text-slate-2">
            {["Built on AWS", "Claude", "Llama", "Amazon Nova", "Stripe-ready", "GitHub"].map((t) => (
              <span key={t} className="rounded-full border border-line bg-charcoal px-3 py-1.5">
                {t}
              </span>
            ))}
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {SERVICES.map(({ icon: Icon, title, body }, i) => (
            <div key={title} data-reveal data-reveal-delay={i * 80} className="card card-hover p-6">
              <div className="flex size-10 items-center justify-center rounded-xl bg-pink/10">
                <Icon className="size-5 text-pink" />
              </div>
              <h3 className="mt-4 font-semibold text-white">{title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-slate">{body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
