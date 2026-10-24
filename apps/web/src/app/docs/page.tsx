import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/landing/footer";
import { Navbar } from "@/components/landing/navbar";
import { SupportAssistant } from "@/components/support/assistant";

export const metadata: Metadata = { title: "Docs", description: "How to build, edit and publish apps with Codaq." };

const SECTIONS = [
  {
    id: "start",
    title: "Getting started",
    body: [
      "Create a free account — you get $5.00 of AI credits once, no card required.",
      "On your dashboard, describe the app you want. Be specific about pages, data and style.",
      "Codaq creates a project, writes the code live in the editor, and shows the running app in the preview.",
    ],
  },
  {
    id: "editing",
    title: "Making changes",
    body: [
      "Ask for changes in the Agent panel (\"make the header sticky\", \"add a dark mode toggle\").",
      "You can also edit any file directly in the code editor — changes save automatically.",
      "Every AI change creates a version. Use Restore in the Agent panel to go back.",
      "If the preview shows an error, click \"Fix with AI\". Codaq stops after 5 attempts at the same error to protect your credits.",
    ],
  },
  {
    id: "models",
    title: "AI models",
    body: [
      "Auto picks the best model for each request — cheap models for small edits, stronger ones for full builds.",
      "You can choose a model yourself. Free: Amazon Nova Pro, Llama 4 Maverick and OpenAI gpt-oss-120b (chat only). Pro adds the Codaq agent with Claude Sonnet 4.6 and Haiku 4.5. Scale adds Claude Opus 4.6. Newer models (Claude 5.5, GPT-6) arrive on Scale and Team as they become available.",
    ],
  },
  {
    id: "credits",
    title: "Credits & billing",
    body: [
      "Each generation is billed by the tokens it uses. The live counter in the editor shows the cost as it streams.",
      "Generation needs at least $0.10 of credit. If credit runs out mid-generation, Codaq stops and keeps the files that were completed.",
      "Paid plans add monthly credits: Pro $20, Scale $80, Team $250. Monthly credits don't roll over.",
    ],
  },
  {
    id: "publish",
    title: "Publishing & export",
    body: [
      "Click Publish to put your app on a public URL with SSL. Re-publish to update it.",
      "Download ZIP gives you the full source code — it's yours to keep and host anywhere.",
    ],
  },
  {
    id: "security",
    title: "Security",
    body: [
      "The preview runs in an isolated sandbox with no access to your Codaq account.",
      "Turn on two-factor authentication in Settings → Security.",
    ],
  },
];

export default function DocsPage() {
  return (
    <>
      <Navbar />
      <main className="mx-auto grid max-w-6xl gap-10 px-5 pt-28 pb-24 lg:grid-cols-[220px_1fr]">
        <nav className="top-24 hidden h-fit space-y-1 lg:sticky lg:block" aria-label="Docs">
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#${s.id}`} className="block rounded-lg px-3 py-1.5 text-sm text-slate hover:bg-white/[0.04] hover:text-white">
              {s.title}
            </a>
          ))}
        </nav>
        <article>
          <p className="eyebrow">Documentation</p>
          <h1 className="mt-3 text-4xl font-bold text-white">Build with Codaq</h1>
          <p className="mt-4 text-lg text-slate">Everything you need to go from idea to a live app.</p>
          {SECTIONS.map((s) => (
            <section key={s.id} id={s.id} className="mt-12 scroll-mt-24">
              <h2 className="text-2xl font-semibold text-white">{s.title}</h2>
              <ul className="mt-4 space-y-3">
                {s.body.map((b) => (
                  <li key={b} className="flex gap-3 text-slate-2">
                    <span className="mt-2.5 size-1.5 shrink-0 rounded-full bg-pink" />
                    {b}
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <div className="card mt-14 p-6">
            <p className="text-white">Ready to try it?</p>
            <Link href="/signup" className="btn-primary mt-4">
              Start building free
            </Link>
          </div>
        </article>
      </main>
      <Footer />
      <SupportAssistant />
    </>
  );
}
