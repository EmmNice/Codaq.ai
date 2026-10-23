"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowUpRight, Clock, FolderOpen } from "lucide-react";
import { CreditBadge } from "@/components/app/credit-badge";
import { createProject, nameFromPrompt } from "@/components/app/new-project";
import { useSession } from "@/components/app/session";
import { AppShell } from "@/components/app/sidebar";
import { PromptBox } from "@/components/prompt/prompt-box";
import type { ModelChoice } from "@/components/prompt/model-picker";
import { Alert } from "@codaq/ui";
import { takePendingPrompt } from "@/lib/pending-prompt";
import { queueAutostart } from "@/lib/autostart";
import { timeAgo } from "@/lib/time";

const QUICK_ACTIONS = [
  "Generate a database system for an inventory app",
  "Orchestrate an agentic workspace with task boards",
  "Build a SaaS landing page with pricing and FAQ",
  "Create a personal finance dashboard with charts",
];

export default function HomePage() {
  const { me, projects, refreshProjects } = useSession();
  const router = useRouter();
  const [pending] = useState(() => (typeof window === "undefined" ? null : takePendingPrompt()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstName = (me.name ?? me.email.split("@")[0] ?? "").split(" ")[0];

  async function start({ prompt, model }: { prompt: string; model: ModelChoice }) {
    setBusy(true);
    setError(null);
    try {
      const p = await createProject(nameFromPrompt(prompt), prompt.slice(0, 500));
      queueAutostart(p.projectId, { prompt, model });
      await refreshProjects();
      router.push(`/workspace?p=${p.projectId}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <AppShell>
      <div className="mx-auto max-w-4xl px-5 pt-20 pb-16 lg:pt-24">
        <div className="flex justify-end">
          <CreditBadge balanceMicro={me.balanceMicro} totalMicro={me.periodCreditsMicro} />
        </div>
        <h1 className="mt-6 text-center text-3xl font-bold tracking-tight text-white sm:text-4xl">
          {firstName ? `${firstName.charAt(0).toUpperCase()}${firstName.slice(1)}, what` : "What"} are we building today?
        </h1>
        <p className="mt-3 text-center text-slate">Describe an app and Codaq will build it with a live preview.</p>

        {me.status !== "ACTIVE" && (
          <div className="mt-6">
            <Alert>Your account is paused ({me.status.toLowerCase().replace(/_/g, " ")}). Contact support@codaq.com.</Alert>
          </div>
        )}
        {me.balanceMicro < 100_000 && me.status === "ACTIVE" && (
          <div className="mt-6">
            <Alert kind="info">
              You&apos;re out of credits.{" "}
              <Link href="/billing" className="font-medium text-pink underline">
                Upgrade your plan
              </Link>{" "}
              to keep building.
            </Alert>
          </div>
        )}
        {error && (
          <div className="mt-6">
            <Alert>{error}</Alert>
          </div>
        )}

        <div className="mt-8">
          <PromptBox
            autoFocus
            busy={busy}
            showCategories={false}
            submitLabel="Start building"
            initialPrompt={pending?.prompt ?? ""}
            initialModel={(pending?.model as ModelChoice) ?? "auto"}
            quickActions={QUICK_ACTIONS}
            onSubmit={start}
          />
        </div>

        <section className="mt-16">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Recent projects</h2>
            {projects.length > 0 && (
              <Link href="/projects" className="text-xs text-slate hover:text-white">
                View all
              </Link>
            )}
          </div>
          {projects.length === 0 ? (
            <div className="mt-4 rounded-2xl border border-dashed border-line p-8 text-center text-sm text-slate">
              <FolderOpen className="mx-auto mb-3 size-6 text-slate" />
              Your projects will appear here.
            </div>
          ) : (
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {projects.slice(0, 6).map((p) => (
                <Link key={p.projectId} href={`/workspace?p=${p.projectId}`} className="card card-hover group p-4">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="truncate font-medium text-white">{p.name}</h3>
                    <ArrowUpRight className="size-4 shrink-0 text-slate transition group-hover:text-pink" />
                  </div>
                  <p className="mt-1 line-clamp-2 min-h-[2.5rem] text-xs text-slate">{p.description ?? `${p.fileCount} files`}</p>
                  <p className="mt-3 flex items-center gap-1.5 text-[11px] text-slate">
                    <Clock className="size-3" /> {timeAgo(p.updatedAt)}
                  </p>
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>
    </AppShell>
  );
}
