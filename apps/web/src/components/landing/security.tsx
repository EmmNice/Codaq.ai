import { Boxes, Fingerprint, ScrollText, ShieldCheck } from "lucide-react";

const ITEMS = [
  {
    icon: Boxes,
    title: "Isolated sandboxes",
    body: "Generated code runs in your browser or in single-use cloud containers with no access to Codaq systems or other users.",
  },
  {
    icon: ShieldCheck,
    title: "Abuse protection",
    body: "Rate limits, bot detection and a web application firewall keep the platform fast and fair for everyone.",
  },
  {
    icon: Fingerprint,
    title: "Secure sign-in",
    body: "Multi-factor authentication, Google and GitHub sign-in, with SSO/SAML on Enterprise.",
  },
  {
    icon: ScrollText,
    title: "Audit & admin controls",
    body: "Every billing and admin action is recorded. Enterprise teams get audit logs and access controls.",
  },
];

export function Security() {
  return (
    <section id="security" className="relative scroll-mt-20 py-24 sm:py-28">
      <div className="mx-auto max-w-7xl px-5 lg:px-8">
        <div data-reveal className="mx-auto max-w-2xl text-center">
          <p className="eyebrow">Enterprise-grade security</p>
          <h2 className="mt-4 text-4xl font-bold tracking-tight text-white sm:text-5xl">Safe by design as you scale.</h2>
          <p className="mt-5 text-lg text-slate">
            Your code and data stay yours. Untrusted code never touches our core systems.
          </p>
        </div>
        <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {ITEMS.map(({ icon: Icon, title, body }, i) => (
            <div key={title} data-reveal data-reveal-delay={i * 80} className="card card-hover p-6">
              <Icon className="size-6 text-pink" />
              <h3 className="mt-4 font-semibold text-white">{title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-slate">{body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
