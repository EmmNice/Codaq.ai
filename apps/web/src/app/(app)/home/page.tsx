"use client";

import { useByokKeys } from "@/lib/byok";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowUp, ChevronRight, GitPullRequest, LayoutDashboard, Loader2, Plus, ShieldCheck, ShoppingBag, Sparkles, CalendarDays, Table2, X, Zap } from "lucide-react";
import { RepoPicker } from "@/components/workspace/repo-picker";
import { VoiceButton } from "@/components/prompt/voice-button";
import { Alert, cn } from "@codaq/ui";
import { maskChatSecrets, onlySecrets, SECRET_REMOVED_MESSAGE } from "@codaq/core";
import { createProject, nameFromPrompt } from "@/components/app/new-project";
import { useSession } from "@/components/app/session";
import { ModelPicker, type ModelChoice } from "@/components/prompt/model-picker";
import { useAutonomy, useModelChoice } from "@/lib/agent-prefs";
import type { Project } from "@/lib/api";
import { queueAutostart } from "@/lib/autostart";
import { takePendingPrompt } from "@/lib/pending-prompt";
import { timeAgo } from "@/lib/time";

const SUGGESTIONS = [
  { icon: LayoutDashboard, text: "Build a sales dashboard with charts and filters" },
  { icon: CalendarDays, text: "Create a booking page for appointments" },
  { icon: ShoppingBag, text: "Make an online store with a cart and checkout" },
  { icon: Table2, text: "Turn my spreadsheet into a simple internal tool" },
];

const BANNER_KEY = "codaq:hide-upgrade-banner";

/** Two overlapping tiles that stand in for project thumbnails. */
function JumpBackIn({ project }: { project: Project }) {
  return (
    <Link href={`/workspace?p=${project.projectId}`} className="block overflow-hidden rounded-2xl border border-line bg-charcoal transition hover:border-slate/50">
      <div className="flex items-center justify-between px-5 pt-4">
        <span className="text-[15px] text-white">Jump back in</span>
        <ChevronRight className="size-5 text-slate" />
      </div>
      <div className="relative mt-3 h-36 overflow-hidden">
        <div className="absolute top-6 left-[8%] h-40 w-[52%] -rotate-3 rounded-xl bg-gradient-to-br from-[#e6dcff] to-[#c9b8ff] shadow-xl" />
        <div className="absolute top-3 right-[6%] h-40 w-[52%] rotate-2 rounded-xl bg-gradient-to-br from-[#fff1e6] to-[#ffd9c2] shadow-xl" />
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-charcoal via-charcoal/80 to-transparent px-5 pt-8 pb-3">
          <p className="truncate text-sm font-medium text-white">{project.name}</p>
          <p className="text-xs text-slate">Edited {timeAgo(project.updatedAt)}</p>
        </div>
      </div>
    </Link>
  );
}

export default function HomePage() {
  const { me, projects, refreshProjects, workspace, workspaceId } = useSession();
  // Own API keys appear in the picker on paid plans (the server enforces the plan too).
  const byokKeys = useByokKeys(me.plan !== "FREE");
  const router = useRouter();
  const [prompt, setPrompt] = useState("");
  // Remembered across refreshes (and shared with the editor).
  const [model, setModel] = useModelChoice();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showBanner, setShowBanner] = useState(false);

  useEffect(() => {
    // Browser-only state (sessionStorage/localStorage) can't be read during the static build,
    // so it's restored once after mount: a prompt typed on the landing page, and the banner choice.
    const pending = takePendingPrompt();
    /* eslint-disable react-hooks/set-state-in-effect */
    if (pending) {
      setPrompt(pending.prompt);
      // A model picked on the landing page wins; "Auto" there doesn't erase a saved choice.
      if (pending.model && pending.model !== "auto") setModel(pending.model as ModelChoice);
    }
    setShowBanner(me.plan === "FREE" && localStorage.getItem(BANNER_KEY) !== "1");
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [me.plan, setModel]);

  const firstName = (me.firstName || me.name || me.email.split("@")[0] || "").split(" ")[0]!;
  const greetingName = firstName.charAt(0).toUpperCase() + firstName.slice(1);
  const canSend = prompt.trim().length >= 3 && !busy && me.status === "ACTIVE";
  const [repoPicker, setRepoPicker] = useState(false);
  const [autonomy, setAutonomy] = useAutonomy();

  async function start() {
    if (!canSend) return;
    // A pasted key never leaves the browser (and never names a project).
    if (onlySecrets(prompt)) {
      setError(SECRET_REMOVED_MESSAGE);
      return;
    }
    const text = maskChatSecrets(prompt).text.trim();
    setBusy(true);
    setError(null);
    try {
      const p = await createProject(nameFromPrompt(text), text.slice(0, 500), workspace?.role === "owner" ? workspaceId : undefined);
      queueAutostart(p.projectId, { prompt: text, model });
      // Straight to the project: it shows the message at once while it opens.
      router.push(`/workspace?p=${p.projectId}`);
      void refreshProjects();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <div className="flex min-h-full flex-col">
        {showBanner && (
          <div className="relative border-b border-[#1d3b5c] bg-[#0f2740] px-12 py-4 text-center">
            <p className="text-[15px] text-[#cfe3ff]">Upgrade to Plus to get $20 of AI credit every month.</p>
            <Link href="/billing" className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-sm text-white hover:bg-white/15">
              <Sparkles className="size-4" /> Upgrade
            </Link>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => {
                localStorage.setItem(BANNER_KEY, "1");
                setShowBanner(false);
              }}
              className="absolute top-3 right-3 p-1.5 text-[#cfe3ff]/70 hover:text-white"
            >
              <X className="size-4" />
            </button>
          </div>
        )}

        <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-5 pt-10 pb-6 lg:pt-20">
          <h1 className="text-[2rem] leading-tight font-semibold tracking-tight text-white sm:text-4xl">
            {greetingName ? `${greetingName}, what` : "What"} are we working on today?
          </h1>

          <div className="mt-8 space-y-3">
            {me.status !== "ACTIVE" && <Alert>Your account is paused. Contact support for help.</Alert>}
            {me.balanceMicro < 100_000 && me.status === "ACTIVE" && (
              <Alert kind="info">
                You&apos;re out of credit.{" "}
                <Link href="/billing" className="font-medium text-pink underline">
                  Choose a plan
                </Link>{" "}
                to keep building.
              </Alert>
            )}
            {error && <Alert>{error}</Alert>}

            {projects[0] && <JumpBackIn project={projects[0]} />}

            {SUGGESTIONS.map(({ icon: Icon, text }) => (
              <button
                key={text}
                type="button"
                onClick={() => setPrompt(text)}
                className="flex w-full items-center gap-3 rounded-xl border border-line bg-charcoal px-4 py-3.5 text-left text-[15px] text-slate-2 transition hover:border-slate/50 hover:text-white"
              >
                <Icon className="size-[18px] text-slate" strokeWidth={1.75} /> {text}
              </button>
            ))}
          </div>

          <div className="flex-1" />

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void start();
            }}
            className="sticky bottom-4 mt-8 rounded-2xl border border-line bg-charcoal p-3 shadow-2xl shadow-black/40 transition focus-within:border-pink/60"
          >
            <label htmlFor="home-prompt" className="sr-only">
              Describe what you want to build
            </label>
            <textarea
              id="home-prompt"
              rows={2}
              value={prompt}
              maxLength={8000}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void start();
                }
              }}
              placeholder="Start chatting or describe an app…"
              className="block w-full resize-none bg-transparent px-2 py-1 text-base text-white outline-none placeholder:text-slate focus-visible:outline-none"
            />
            <div className="mt-2 flex items-center justify-between">
              <div className="flex items-center gap-1">
                <button type="button" disabled title="Attachments are coming soon" className="rounded-full p-2 text-slate disabled:opacity-60" aria-label="Attach (coming soon)">
                  <Plus className="size-5" />
                </button>
                <VoiceButton onText={(t) => setPrompt((v) => (v.trim() ? `${v.trim()} ${t}` : t))} disabled={me.status !== "ACTIVE"} />
                <button
                  type="button"
                  onClick={() => setRepoPicker(true)}
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs text-slate-2 transition hover:bg-white/[0.06] hover:text-white"
                  aria-label="Work on a GitHub or GitLab repository"
                  title="Work on a GitHub or GitLab repository"
                >
                  <GitPullRequest className="size-4" /> <span className="hidden sm:inline">Repository</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAutonomy(autonomy === "auto" ? "ask" : "auto")}
                  aria-pressed={autonomy === "auto"}
                  title={autonomy === "auto" ? "Autonomous: Codaq does sensitive steps (deleting your files, new packages, destructive commands) without asking. Click to make it ask first." : "Codaq asks before sensitive steps. Click to let it work autonomously without asking."}
                  className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs transition", autonomy === "auto" ? "bg-pink/20 text-white ring-1 ring-pink/40" : "bg-white/[0.06] text-slate-2 hover:text-white")}
                >
                  {autonomy === "auto" ? <Zap className="size-3.5" /> : <ShieldCheck className="size-3.5" />}
                  {autonomy === "auto" ? "Autonomous" : "Ask first"}
                </button>
              </div>
              <div className="flex items-center gap-2">
                <ModelPicker value={model} onChange={setModel} align="right" direction="up" modes={me.modes} byok={byokKeys ?? undefined} currentPlan={me.plan} />
                <button
                  type="submit"
                  disabled={!canSend}
                  aria-label="Start"
                  className={cn("flex size-9 items-center justify-center rounded-full transition", canSend ? "bg-pink text-white" : "bg-white/[0.06] text-slate")}
                >
                  {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
      {repoPicker && (
        <RepoPicker
          onClose={() => setRepoPicker(false)}
          onLinked={async (projectId) => {
            await refreshProjects();
            router.push(`/workspace?p=${projectId}`);
          }}
        />
      )}
    </>
  );
}
