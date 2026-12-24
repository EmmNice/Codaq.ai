"use client";

import { useState } from "react";
import { ChevronDown, Loader2, Plus, Send } from "lucide-react";
import { Alert, cn } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, inputClass, Loading, Pill, RefreshButton, Tabs, ago, useLoad } from "@/components/ui";
import { adminApi, can, type Article, type ArticleInput, type Knowledge } from "@/lib/admin-api";

const TABS = [
  { id: "ours", label: "Our articles" },
  { id: "builtin", label: "Built in (from the code)" },
  { id: "questions", label: "What people ask" },
] as const;
type Tab = (typeof TABS)[number]["id"];

export default function KnowledgePage() {
  const { staff } = useStaff();
  const allowed = can.has(staff.role, ["kb:write", "support:read"]);
  const canWrite = can.writeKb(staff.role);
  const [tab, setTab] = useState<Tab>("ours");
  const { data, error, loading, refresh } = useLoad(() => (allowed ? adminApi.knowledge() : Promise.resolve(null)), [allowed]);

  if (!allowed) {
    return (
      <Shell title="Knowledge base">
        <Alert kind="info">Your role doesn&apos;t include the knowledge base.</Alert>
      </Shell>
    );
  }

  return (
    <Shell title="Knowledge base" actions={<RefreshButton onClick={() => void refresh()} loading={loading} />}>
      <ErrorNote error={error} />
      <Loading show={!data && loading}>
        {data && (
          <div className="space-y-4">
            <p className="text-xs text-slate-2">
              The assistant answers from these and the built-in articles. Staff articles take priority. Model: <span className="font-mono text-slate">{data.model}</span>
            </p>
            <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
              <div className="min-w-0 space-y-4">
                <Tabs value={tab} options={TABS as unknown as { id: Tab; label: string }[]} onChange={setTab} />
                {tab === "ours" && <OurArticles articles={data.articles} canWrite={canWrite} onChanged={refresh} />}
                {tab === "builtin" && <Builtin items={data.builtin} />}
                {tab === "questions" && <Questions items={data.questions} />}
              </div>
              <TryAssistant />
            </div>
          </div>
        )}
      </Loading>
    </Shell>
  );
}

const EMPTY: ArticleInput = { title: "", body: "", tags: [], status: "published" };

function OurArticles({ articles, canWrite, onChanged }: { articles: Article[]; canWrite: boolean; onChanged: () => Promise<void> }) {
  // null = list; "new" = creating; otherwise the article being edited.
  const [editing, setEditing] = useState<Article | "new" | null>(null);
  if (editing) return <Editor article={editing === "new" ? null : editing} onDone={async (changed) => { setEditing(null); if (changed) await onChanged(); }} />;
  return (
    <Card
      title={`Our articles (${articles.length})`}
      actions={
        canWrite && (
          <button type="button" className="btn-primary px-3 py-1.5 text-xs" onClick={() => setEditing("new")}>
            <Plus className="size-3.5" /> New article
          </button>
        )
      }
    >
      <ul className="divide-y divide-line-soft">
        {articles.length === 0 && <li className="px-4 py-10 text-center text-slate">No staff articles yet. The assistant uses the built-in ones.</li>}
        {articles.map((a) => (
          <li key={a.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-white">{a.title}</p>
              <p className="mt-0.5 line-clamp-2 text-xs text-slate">{a.body}</p>
              <p className="mt-1 text-[11px] text-slate">
                {a.tags.length > 0 && <>{a.tags.map((t) => `#${t}`).join(" ")} · </>}
                updated {ago(a.updatedAt)} by {a.updatedBy}
              </p>
            </div>
            <Pill value={a.status} />
            {canWrite && (
              <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setEditing(a)}>
                Edit
              </button>
            )}
          </li>
        ))}
      </ul>
      {!canWrite && <p className="border-t border-line-soft px-4 py-2 text-[11px] text-slate">Read-only: your role can view articles but not edit them.</p>}
    </Card>
  );
}

function Editor({ article, onDone }: { article: Article | null; onDone: (changed: boolean) => Promise<void> }) {
  const [form, setForm] = useState({ ...(article ?? EMPTY), tags: (article?.tags ?? []).join(", ") });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = form.title.trim().length >= 3 && form.body.trim().length >= 10;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onDone(true);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const body = (): ArticleInput => ({
    title: form.title.trim(),
    body: form.body.trim(),
    tags: form.tags.split(",").map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 2).slice(0, 12),
    status: form.status,
  });

  return (
    <Card title={article ? "Edit article" : "New article"}>
      <form
        className="space-y-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => (article ? adminApi.updateArticle(article.id, body()) : adminApi.createArticle(body())));
        }}
      >
        {error && <Alert>{error}</Alert>}
        <label className="block">
          <span className="text-xs font-medium text-slate-2">Title</span>
          <input value={form.title} maxLength={160} onChange={(e) => setForm({ ...form, title: e.target.value })} className={cn(inputClass, "mt-1.5")} placeholder="e.g. How refunds work" />
        </label>
        <label className="block">
          <span className="text-xs font-medium text-slate-2">Body</span>
          <textarea value={form.body} rows={12} maxLength={20000} onChange={(e) => setForm({ ...form, body: e.target.value })} className={cn(inputClass, "mt-1.5 resize-y font-mono text-xs sm:text-xs")} />
        </label>
        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <label className="block">
            <span className="text-xs font-medium text-slate-2">Tags (comma separated)</span>
            <input value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} className={cn(inputClass, "mt-1.5")} placeholder="billing, refunds" />
          </label>
          <label className="flex items-center gap-2 pb-2 text-xs text-slate-2">
            <input type="checkbox" checked={form.status === "published"} onChange={(e) => setForm({ ...form, status: e.target.checked ? "published" : "draft" })} /> Published (the assistant uses it)
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {article && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (confirm(`Delete "${article.title}"? This can't be undone.`)) void run(() => adminApi.deleteArticle(article.id));
              }}
              className="mr-auto text-xs text-danger hover:underline disabled:opacity-50"
            >
              Delete article
            </button>
          )}
          <button type="button" className="btn-ghost ml-auto px-3 py-2 text-xs" disabled={busy} onClick={() => void onDone(false)}>
            Cancel
          </button>
          <button type="submit" className="btn-primary px-4 py-2 text-xs disabled:opacity-50" disabled={busy || !valid}>
            {busy && <Loader2 className="size-3.5 animate-spin" />} {article ? "Save" : "Create"}
          </button>
        </div>
      </form>
    </Card>
  );
}

function Builtin({ items }: { items: Knowledge["builtin"] }) {
  return (
    <Card title={`Built in (${items.length})`}>
      <ul className="divide-y divide-line-soft">
        {items.map((a) => (
          <li key={a.id}>
            <details className="group px-4 py-3">
              <summary className="flex cursor-pointer list-none items-center gap-2 text-white">
                <ChevronDown className="size-4 shrink-0 text-slate transition group-open:rotate-180" />
                <span className="flex-1">{a.title}</span>
                <span className="hidden text-[11px] text-slate sm:inline">{a.tags.map((t) => `#${t}`).join(" ")}</span>
              </summary>
              <p className="mt-2 pl-6 text-xs whitespace-pre-wrap text-slate-2">{a.body}</p>
            </details>
          </li>
        ))}
      </ul>
      <p className="border-t border-line-soft px-4 py-2 text-[11px] text-slate">These come from the code (plans, models and prices stay current by themselves). Write a staff article to override one.</p>
    </Card>
  );
}

function Questions({ items }: { items: Knowledge["questions"] }) {
  const [onlyHuman, setOnlyHuman] = useState(false);
  const shown = onlyHuman ? items.filter((q) => q.needsHuman) : items;
  return (
    <Card
      title={`Recent questions (${items.length}, last 3 days)`}
      actions={
        <label className="flex items-center gap-2 text-xs text-slate-2">
          <input type="checkbox" checked={onlyHuman} onChange={(e) => setOnlyHuman(e.target.checked)} /> Only those needing a person
        </label>
      }
    >
      <ul className="divide-y divide-line-soft">
        {shown.length === 0 && <li className="px-4 py-10 text-center text-slate">No questions.</li>}
        {shown.map((q, i) => (
          <li key={`${q.at}-${i}`} className={cn("px-4 py-3", q.needsHuman && "border-l-2 border-warning bg-warning/[0.05]")}>
            <p className="text-[11px] text-slate">
              {ago(q.at)} · {q.topic}
              {q.plan ? ` · ${q.plan}` : ""} · {q.signedIn ? "signed in" : "visitor"}
              {q.needsHuman && <span className="ml-2 rounded bg-warning/20 px-1.5 py-0.5 text-[10px] font-semibold text-warning">NEEDS A PERSON</span>}
            </p>
            <p className="mt-1 text-sm text-white">{q.question}</p>
            <details className="mt-1">
              <summary className="cursor-pointer text-[11px] text-accent-300">Assistant&apos;s reply</summary>
              <p className="mt-1 text-xs whitespace-pre-wrap text-slate-2">{q.reply}</p>
            </details>
          </li>
        ))}
      </ul>
      <p className="border-t border-line-soft px-4 py-2 text-[11px] text-slate">Questions that needed a person often point to a missing article.</p>
    </Card>
  );
}

function TryAssistant() {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Awaited<ReturnType<typeof adminApi.testAssistant>> | null>(null);
  return (
    <Card title="Try the assistant" className="self-start">
      <form
        className="space-y-2 p-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            setAnswer(await adminApi.testAssistant(question.trim()));
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="block">
          <span className="text-xs font-medium text-slate-2">Ask as a visitor would</span>
          <textarea value={question} rows={3} maxLength={1000} onChange={(e) => setQuestion(e.target.value)} className={cn(inputClass, "mt-1.5")} placeholder="e.g. Can I get a refund?" />
        </label>
        <div className="flex justify-end">
          <button type="submit" disabled={busy || question.trim().length < 3} className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50">
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />} Ask
          </button>
        </div>
        {error && <Alert>{error}</Alert>}
        {answer && (
          <div className="rounded-lg border border-line-soft bg-obsidian p-3">
            <p className="text-sm whitespace-pre-wrap text-slate-2">{answer.reply}</p>
            <p className="mt-2 text-[11px] text-slate">
              Topic {answer.topic}
              {answer.needsHuman && " · would hand off to a person"}
              {!answer.handoff.available && answer.handoff.reason ? ` · handoff unavailable (${answer.handoff.reason})` : ""}
            </p>
          </div>
        )}
      </form>
    </Card>
  );
}
