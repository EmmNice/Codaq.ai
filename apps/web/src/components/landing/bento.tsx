import { CheckCircle2, GitBranch, GitPullRequest, Globe2, Lock, Terminal } from "lucide-react";
import { siteConfig } from "@/lib/site";
import { cn } from "@codaq/ui";
import { CreditMeter } from "./credit-meter";
import { LivePreviewCard } from "./live-preview-card";
import { RoutingGraphic } from "./routing-graphic";

function Card({
  className,
  eyebrow,
  title,
  body,
  children,
  delay = 0,
}: {
  className?: string;
  eyebrow: string;
  title: string;
  body: string;
  children?: React.ReactNode;
  delay?: number;
}) {
  return (
    <article
      data-reveal
      data-reveal-delay={delay}
      className={cn("card card-hover group relative flex flex-col overflow-hidden p-6", className)}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute -top-24 -right-24 size-56 rounded-full bg-pink/0 blur-3xl transition-colors duration-500 group-hover:bg-pink/15"
      />
      <p className="eyebrow">{eyebrow}</p>
      <h3 className="mt-3 text-xl font-semibold text-white">{title}</h3>
      <p className="mt-2 text-sm leading-relaxed text-slate">{body}</p>
      {children && <div className="mt-6 flex-1">{children}</div>}
    </article>
  );
}

export function Bento() {
  return (
    <section id="features" className="relative scroll-mt-20 py-24 sm:py-32">
      <div className="mx-auto max-w-7xl px-5 lg:px-8">
        <div data-reveal className="mx-auto max-w-2xl text-center">
          <p className="eyebrow">Meet Codaq</p>
          <h2 className="mt-4 text-4xl font-bold tracking-tight text-white sm:text-5xl">
            Your AI engineer, editor and cloud — in one tab.
          </h2>
          <p className="mt-5 text-lg text-slate">
            Codaq plans, writes and runs real code. You watch it happen live, change anything, and ship when it&apos;s
            ready.
          </p>
        </div>

        <div className="mt-16 grid gap-4 lg:grid-cols-3 lg:grid-rows-[auto_auto]">
          <Card
            className="lg:col-span-2"
            eyebrow="Live preview"
            title="Watch your app write itself"
            body="Code streams into a real editor line by line while the preview updates beside it. Switch between desktop, tablet and mobile at any time."
          >
            <LivePreviewCard />
          </Card>

          <Card
            delay={100}
            eyebrow="Smart AI routing"
            title="The right model for every prompt"
            body="A fast router reads each request and sends it to the cheapest model that can do it well — so small edits cost cents, not dollars."
          >
            <RoutingGraphic />
          </Card>

          <Card
            delay={0}
            eyebrow="Free to start"
            title="$5 in AI credits on us"
            body="Sign up and start building immediately — no card required. Upgrade only when you're ready to go further."
          >
            <CreditMeter />
          </Card>

          <Card
            delay={100}
            eyebrow="One-click hosting"
            title="Deployed in seconds"
            body={`Publish to a live URL on ${siteConfig.appsDomain} with automatic SSL, or connect your own domain.`}
          >
            <div className="rounded-xl border border-line-soft bg-obsidian p-4">
              <div className="flex items-center gap-2 rounded-lg bg-charcoal px-3 py-2 font-mono text-xs">
                <Lock className="size-3.5 text-success" />
                <span className="text-white">my-crm</span>
                <span className="text-slate">.{siteConfig.appsDomain}</span>
              </div>
              <ul className="mt-3 space-y-2 text-xs">
                {["Build completed", "SSL certificate issued", "Live on global CDN"].map((s) => (
                  <li key={s} className="flex items-center gap-2 text-slate-2">
                    <CheckCircle2 className="size-3.5 text-success" />
                    {s}
                  </li>
                ))}
              </ul>
            </div>
          </Card>

          <Card
            delay={200}
            eyebrow="Developer tools"
            title="GitHub, terminal & debugger"
            body="Push to your repo or open a pull request in one click. Run commands and let the agent fix errors from the logs."
          >
            <div className="space-y-2 rounded-xl border border-line-soft bg-obsidian p-4 font-mono text-[11px]">
              <div className="flex items-center gap-2 text-slate-2">
                <Terminal className="size-3.5 text-pink" />
                <span className="text-slate">$</span> npm run build
              </div>
              <div className="text-success">✓ Compiled successfully in 4.2s</div>
              <div className="flex items-center gap-2 text-slate-2">
                <GitBranch className="size-3.5 text-pink" /> codaq/add-pricing-page
              </div>
              <div className="flex items-center gap-2 text-slate-2">
                <GitPullRequest className="size-3.5 text-success" /> Pull request #42 opened
              </div>
            </div>
          </Card>
        </div>

        <div data-reveal className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { icon: Globe2, title: "Full-stack by default", body: "Frontend, API, database and auth generated together." },
            { icon: GitBranch, title: "Version history", body: "Every AI change is a checkpoint you can restore." },
            { icon: Terminal, title: "Real runtime", body: "Isolated cloud sandboxes run your backend code." },
            { icon: Lock, title: "Yours to keep", body: "Export as ZIP or sync to GitHub — no lock-in." },
          ].map(({ icon: Icon, title, body }) => (
            <div key={title} className="card card-hover flex gap-3 p-5">
              <Icon className="mt-0.5 size-5 shrink-0 text-pink" />
              <div>
                <h3 className="text-sm font-semibold text-white">{title}</h3>
                <p className="mt-1 text-sm text-slate">{body}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
