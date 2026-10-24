import type { Metadata } from "next";
import Link from "next/link";
import { Bot, Brain, Code2, Eye, FileDown, GitBranch, Hand, History, ImageIcon, KeyRound, LayoutTemplate, ListChecks, MessageSquare, MonitorSmartphone, Route, ShieldCheck, Smartphone, Square, Wand2 } from "lucide-react";
import { FeatureSection, type FeatureItem } from "@/components/marketing/feature-grid";
import { MarketingPage } from "@/components/marketing/page-shell";

export const metadata: Metadata = { title: "Features", description: "How Codaq builds apps: an AI agent that plans, writes, runs and checks your code, live preview, versions, model choice and more." };

const BUILD: FeatureItem[] = [
  { icon: Bot, title: "An agent that builds, not just suggests", body: "Describe the app and the Codaq agent does the work: it plans the pages and data, writes and edits the files, installs packages and runs the app in its own workspace.", points: ["Reads your existing code before changing it", "Works across many files in one task", "Explains what it changed when it's done"] },
  { icon: ListChecks, title: "It checks its own work", body: "Before it reports back, Codaq builds the app, opens it in a real browser on desktop and phone sizes, reviews the design from screenshots and tests the backend. Problems it finds go straight into a repair round.", points: ["Up to two automatic repair rounds", "Generated code scanned for leaked keys and common flaws"] },
  { icon: MessageSquare, title: "Chat to plan first", body: "Not ready to build? Ask questions, compare approaches and plan your app in chat. Nothing in your project changes until you ask for it." },
  { icon: Hand, title: "Steer it while it works", body: "Send a message mid-task (\"keep the blue header\") and the agent reads it before its next step. Stop any task in seconds; you only pay for the work already done." },
  { icon: ShieldCheck, title: "You stay in control", body: "By default the agent asks before anything hard to undo: deleting your files, rewriting most of a file, adding an uncommon package or running a command that could destroy data. Prefer to step away? Turn on autonomous mode." },
  { icon: KeyRound, title: "Keys never go in the chat", body: "When your app needs an API key, the agent shows a secure box. The value is encrypted with your project and the AI never sees it." },
];

const EDIT: FeatureItem[] = [
  { icon: Eye, title: "Live preview", body: "See the app running as the files arrive, and switch between desktop, tablet and phone widths. If the preview shows an error, Fix with AI sends it straight to the agent." },
  { icon: Code2, title: "A real code editor", body: "Open any file and change it yourself. Your edits save automatically and the agent picks them up on its next task." },
  { icon: History, title: "Every change is a version", body: "Each task saves a numbered version. Restore any earlier point in one click; restoring never deletes later work, so you can always go forward again." },
  { icon: FileDown, title: "Your code is yours", body: "Download any project as a ZIP, or export every project at once, and host it wherever you like." },
];

const MODELS: FeatureItem[] = [
  { icon: Route, title: "Auto picks the right model", body: "A small model reads each request and sends it to the best model for the job on your plan: fast ones for questions and small edits, stronger ones for new apps and complex changes. You don't pay top rates for simple work." },
  { icon: Brain, title: "Or choose one yourself", body: "Pick a specific model from the model picker for a task. Paid plans include Claude models; higher plans add the strongest ones and newer models as they arrive." },
  { icon: Square, title: "Work that doesn't stall", body: "If a model is unavailable at that moment, Codaq continues with another one on your plan and tells you which, so a build doesn't fail halfway." },
];

const MORE: FeatureItem[] = [
  { icon: Wand2, title: "Logos and images", body: "The agent can design a logo with a dark version, app icon and favicon, add photos from a curated library, or generate custom images for your app." },
  { icon: LayoutTemplate, title: "Start from an example", body: "Begin from a dashboard, sales pipeline, store, restaurant, portfolio or fitness app and make it yours." },
  { icon: GitBranch, title: "Bring your own code", body: "Import a repository from GitHub or GitLab, or upload a ZIP, and keep building on it with the agent." },
  { icon: MonitorSmartphone, title: "Responsive by default", body: "Apps are checked at phone width as well as desktop, so layouts that break on small screens get fixed before you see them." },
  { icon: ImageIcon, title: "Clean, modern design", body: "The agent reviews screenshots of what it built and fixes contrast, spacing and layout problems, not just errors." },
  { icon: Smartphone, title: "Build from your phone", body: "The Codaq mobile app lets you chat with the agent, preview and publish your projects on the go. Coming soon to the App Store and Google Play." },
];

export default function FeaturesPage() {
  return (
    <MarketingPage eyebrow="Features" title="From an idea to a working app" intro="Codaq is an AI app builder that does the whole job: it plans, writes the code, runs it, checks it in a real browser and fixes what it finds. Here's everything it can do.">
      <nav aria-label="On this page" className="mx-auto mt-10 flex max-w-4xl flex-wrap justify-center gap-2 px-5">
        {[["#build", "Building"], ["#edit", "Editing"], ["#models", "AI models"], ["#more", "And more"]].map(([href, label]) => (
          <a key={href} href={href} className="rounded-full border border-line px-4 py-2 text-sm text-slate-2 hover:border-pink/50 hover:text-white">{label}</a>
        ))}
      </nav>
      <div className="mt-16">
        <FeatureSection id="build" eyebrow="Building" title="Describe it. The agent builds it." intro="Most AI tools hand you code to paste somewhere. Codaq's agent works on your project directly and only stops when the app runs." items={BUILD} />
        <FeatureSection id="edit" eyebrow="Editing" title="See it, change it, undo it" intro="Everything happens in one workspace: the conversation, the running app and the code." items={EDIT} />
        <FeatureSection id="models" eyebrow="AI models" title="The right model for each task" intro="Codaq works with leading models, including Claude, and chooses between them so you get good results at a sensible cost." items={MODELS} />
        <FeatureSection id="more" eyebrow="And more" title="Details that save you time" intro="The small things that make a real app feel finished." items={MORE} />
      </div>
      <p className="mx-auto max-w-3xl px-5 pb-6 text-center text-sm text-slate">
        Want the technical details? Read <Link href="/docs/building/how-the-agent-works" className="text-pink hover:underline">how the agent works</Link>, or see <Link href="/platform" className="text-pink hover:underline">the platform</Link> your apps run on.
      </p>
    </MarketingPage>
  );
}
