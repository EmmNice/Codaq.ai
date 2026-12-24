import Image from "next/image";
import { Activity, Database, Globe, KeyRound, Lock, ScrollText, ShieldCheck, User, Users } from "lucide-react";

function OrbitDiagram() {
  return (
    <div className="relative mx-auto aspect-square w-full max-w-[420px]" aria-hidden>
      <svg viewBox="0 0 400 400" className="absolute inset-0 size-full">
        <circle cx="200" cy="200" r="150" fill="none" stroke="#ff13f0" strokeWidth="2" strokeDasharray="4 7" className="animate-[spin_40s_linear_infinite] origin-center" />
      </svg>
      <div className="keep-dark absolute top-[14%] left-[16%] rounded-xl border border-white/30 bg-[#0b0b0e] px-5 py-3 text-sm text-white shadow-lg">
        Make my idea real
      </div>
      <div className="absolute top-1/2 right-[2%] flex -translate-y-1/2 items-center gap-2 rounded-xl bg-pink px-5 py-3 text-sm font-medium text-white shadow-lg">
        <Globe className="size-4" /> Publish
      </div>
      <div className="keep-dark absolute bottom-[14%] left-[8%] flex items-center gap-2 rounded-xl border border-white/30 bg-[#0b0b0e] px-5 py-3 text-sm text-white shadow-lg">
        <User className="size-4" /> Agent
      </div>
    </div>
  );
}

const SERVICES = [
  { icon: Database, title: "Database", body: "A managed PostgreSQL-compatible database, set up by the agent when your app needs one." },
  { icon: Globe, title: "Hosting", body: "A live HTTPS address when you publish, or deploy to Vercel or Netlify." },
  { icon: KeyRound, title: "Secrets", body: "API keys go in an encrypted box, never into the chat or your code." },
  { icon: Activity, title: "Run and test", body: "Run Python, Node and Go backends and check the app in a real browser." },
];

const CONTROLS = [
  { icon: ShieldCheck, title: "Isolated previews", body: "Code you generate never runs with access to your account." },
  { icon: Users, title: "Team workspaces", body: "Invite collaborators as Admin, Developer or Viewer." },
  { icon: Lock, title: "Two-factor sign-in", body: "Protect your account with an authenticator app." },
  { icon: ScrollText, title: "Security checks", body: "Generated code is scanned for leaked keys and common flaws." },
];

export function Platform() {
  return (
    <section id="platform" className="scroll-mt-20 py-24 sm:py-32">
      <div className="mx-auto max-w-6xl px-5">
        <h2 data-reveal className="max-w-3xl text-5xl leading-[1.05] font-medium tracking-tight text-white sm:text-7xl">
          Powered by the Codaq platform
        </h2>

        <article data-reveal className="mt-14 grid items-center gap-10 rounded-[28px] bg-[#f5f1ea] p-7 text-[#0b0b0e] sm:p-12 lg:grid-cols-2">
          <div>
            <p className="text-lg font-medium">Codaq Chat</p>
            <h3 className="mt-6 text-5xl leading-[1.05] font-medium tracking-tight sm:text-6xl">
              Describe it.
              <br />
              Publish it.
            </h3>
            <p className="mt-6 max-w-md text-lg text-[#4a4a55]">
              Describe your project and publish it when it&apos;s ready. Codaq writes code you own, keeps every version, and stays out of your way.
            </p>
          </div>
          <OrbitDiagram />
        </article>

        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <article data-reveal className="keep-dark overflow-hidden rounded-[28px] bg-[#16161d] ring-1 ring-white/10">
            <div className="relative h-56 bg-[linear-gradient(135deg,#231526,#16161d)]">
              <Image src="/images/team-building.webp" alt="Developers working at their desks" fill sizes="(min-width: 1024px) 560px, 100vw" className="object-cover" />
            </div>
            <div className="p-7 sm:p-9">
              <p className="font-mono text-xs tracking-[0.22em] text-slate uppercase">Full-stack infrastructure</p>
              <h3 className="mt-3 text-3xl font-medium tracking-tight text-white">Everything your app needs</h3>
              <ul className="mt-6 grid gap-5 sm:grid-cols-2">
                {SERVICES.map(({ icon: Icon, title, body }) => (
                  <li key={title}>
                    <Icon className="size-5 text-pink" strokeWidth={1.75} />
                    <p className="mt-2 font-medium text-white">{title}</p>
                    <p className="mt-1 text-sm text-slate">{body}</p>
                  </li>
                ))}
              </ul>
            </div>
          </article>

          <article id="security" data-reveal className="keep-dark scroll-mt-20 overflow-hidden rounded-[28px] bg-[#16161d] ring-1 ring-white/10">
            <div className="relative h-56 bg-[linear-gradient(135deg,#1a1430,#16161d)]">
              <Image src="/images/enterprise-infrastructure.webp" alt="Engineers reviewing systems in a data center" fill sizes="(min-width: 1024px) 560px, 100vw" className="object-cover object-[50%_30%]" />
            </div>
            <div className="p-7 sm:p-9">
              <p className="font-mono text-xs tracking-[0.22em] text-slate uppercase">Enterprise control</p>
              <h3 className="mt-3 text-3xl font-medium tracking-tight text-white">Secure as you grow</h3>
              <ul className="mt-6 grid gap-5 sm:grid-cols-2">
                {CONTROLS.map(({ icon: Icon, title, body }) => (
                  <li key={title}>
                    <Icon className="size-5 text-pink" strokeWidth={1.75} />
                    <p className="mt-2 font-medium text-white">{title}</p>
                    <p className="mt-1 text-sm text-slate">{body}</p>
                  </li>
                ))}
              </ul>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
