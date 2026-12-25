"use client";

import { cn, Switch } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { useAutonomy, usePlanDefault } from "@/lib/agent-prefs";
import { Panel } from "./ui";
import { WorkingPrefs } from "./appearance";

export function AgentSection() {
  return (
    <>
      <AgentModes />
      <WorkingPrefs />
    </>
  );
}

function AgentModes() {
  const { me } = useSession();
  const [autonomy, setAutonomy] = useAutonomy();
  const [planDefault, setPlanDefault] = usePlanDefault();
  const paid = me.plan !== "FREE";
  // The AI mode is chosen in the prompt box, per message; Settings holds how the agent works.
  if (me.limits.agent === false || !paid)
    return (
      <Panel title="How Codaq works" description="Ask first or Autonomous, and Plan mode, are included in the paid plans.">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line-soft bg-obsidian/60 px-4 py-3">
          <p className="text-sm text-slate-2">{me.limits.agent === false ? "Your plan includes AI chat only." : "On Free, Codaq asks before sensitive steps and builds straight away."}</p>
          <a href="/billing" className="btn-primary px-3 py-1.5 text-xs">
            Upgrade
          </a>
        </div>
      </Panel>
    );
  const options = [
    { id: "ask" as const, title: "Ask first", body: "Codaq stops and asks before sensitive steps: deleting files, adding packages, running risky commands." },
    { id: "auto" as const, title: "Autonomous", body: "Codaq works through the whole task without stopping. You can still message it while it works." },
  ];
  return (
    <>
      <Panel title="How Codaq works" description="Applies to every project on this device.">
        <div role="radiogroup" aria-label="How Codaq works" className="grid gap-2 sm:grid-cols-2">
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={autonomy === o.id}
              onClick={() => setAutonomy(o.id)}
              className={cn("rounded-xl border p-4 text-left transition", autonomy === o.id ? "border-pink/60 bg-pink/10" : "border-line-soft bg-obsidian/60 hover:border-slate/50")}
            >
              <span className="block text-sm font-medium text-white">{o.title}</span>
              <span className="mt-1 block text-xs text-slate">{o.body}</span>
            </button>
          ))}
        </div>
      </Panel>
      <Panel title="Plan mode" description="Codaq writes a plan for you to review before it builds. Tap Build this plan to go ahead, or turn Plan off in the chat box for one message.">
        <div className="flex items-center justify-between gap-4 rounded-xl border border-line-soft bg-obsidian/60 px-4 py-3">
          <p className="text-sm font-medium text-white">{planDefault ? "On by default" : "Off by default"}</p>
          <Switch label="Plan mode by default" checked={planDefault} onChange={setPlanDefault} />
        </div>
      </Panel>
    </>
  );
}
