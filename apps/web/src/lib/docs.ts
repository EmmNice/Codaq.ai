/**
 * Documentation: the articles live as Markdown in apps/web/content/docs/<category>/<slug>.md and
 * are rendered at build time (the site is a static export). This file is the table of contents:
 * order, categories and the one-line summaries used in navigation and search.
 *
 * Server-only (reads the files with fs during the build).
 */
import fs from "node:fs";
import path from "node:path";
import { factTable } from "./docs-facts";

export interface DocMeta {
  slug: string; // "billing/credits-and-usage"
  title: string;
  summary: string;
}

export interface DocCategory {
  id: string;
  title: string;
  docs: DocMeta[];
}

const d = (slug: string, title: string, summary: string): DocMeta => ({ slug, title, summary });

export const DOC_CATEGORIES: DocCategory[] = [
  {
    id: "getting-started",
    title: "Getting started",
    docs: [
      d("getting-started/introduction", "What Codaq is", "How Codaq turns a description into a working app, and what you can build with it."),
      d("getting-started/quickstart", "Build your first app", "From sign-up to a published app in about ten minutes."),
      d("getting-started/writing-prompts", "Writing good requests", "How to describe an app so the agent builds what you mean, and how to steer it."),
    ],
  },
  {
    id: "account",
    title: "Account",
    docs: [
      d("account/create-account", "Creating an account", "Sign-up, email verification, the free credit and the one-account-per-email rule."),
      d("account/sign-in-and-security", "Signing in and account security", "Passwords, resets, two-factor authentication, sessions and paused accounts."),
      d("account/profile-and-settings", "Profile and settings", "Name, username, customer ID, appearance, AI defaults and connected accounts."),
      d("account/workspaces-and-collaborators", "Workspaces and collaborators", "Group projects, invite people with roles, and who pays for what."),
      d("account/notifications", "Notifications, recaps and exports", "Agent sounds and alerts, emails, the weekly recap and exporting all your apps."),
      d("account/close-account", "Closing or deleting your account", "What happens when you close an account, the 14-day restore window and what's kept."),
    ],
  },
  {
    id: "building",
    title: "Building with AI",
    docs: [
      d("building/ai-models", "AI modes", "Codaq Fast, Pro and Max: what each does, which plans include them, and how they pick a model."),
      d("building/chat-and-agent", "Chat and the agent", "The two ways Codaq answers you, and how the agent works on Free."),
      d("building/how-the-agent-works", "How the agent works", "Planning, tools, browser checks, repairs, limits, steering and stopping."),
      d("building/permissions-and-autonomy", "Permissions and autonomous mode", "When the agent asks before acting, and what autonomous mode changes."),
      d("building/projects-and-editor", "Projects, the editor and versions", "Files, editing by hand, versions and restore, limits and downloading your code."),
      d("building/starter-templates", "Starter templates and payments", "Tested starter apps (store, booking, school, POS, ajo, delivery) and modules for Bachs payments, phone sign-in and SMS."),
      d("building/your-own-api-keys", "Using your own API keys", "Run Codaq on your OpenAI, Anthropic, Gemini or OpenRouter key, with no Codaq AI credit used."),
      d("building/secrets-and-env", "API keys and environment variables", "How to give your app secrets safely, and where they're used."),
      d("building/running-code", "Running backends in the Console", "Run Python, Node and Go servers, daily minutes and what they cost."),
      d("building/databases", "Databases", "Managed PostgreSQL-compatible databases for your apps, and how they're billed."),
      d("building/images-and-logos", "Images, logos and designs", "Stock photos, generated and edited images, the logo kit and graphic design."),
    ],
  },
  {
    id: "publishing",
    title: "Publishing and deploying",
    docs: [
      d("publishing/publish", "Publishing to Codaq", "Put an app on a public HTTPS address, update it and remove the badge."),
      d("publishing/deploy", "Deploying to Vercel, Netlify or Railway", "Connect a provider, set variables and deploy, with token help for each."),
      d("publishing/github-and-gitlab", "Working on GitHub and GitLab repositories", "Connect by signing in, pick a repository, and get pull requests from the agent."),
      d("publishing/import", "Importing from GitHub, GitLab or a ZIP", "Bring existing code into Codaq, and what is skipped."),
    ],
  },
  {
    id: "billing",
    title: "Plans and billing",
    docs: [
      d("billing/plans", "Plans and what they include", "Free, Pay as you go, Plus, Scale and Team side by side."),
      d("billing/credits-and-usage", "Credits and how usage is charged", "What uses credit, how a charge is calculated, rates per model and running out."),
      d("billing/subscriptions", "Subscriptions, renewals and cancelling", "Paying for a plan, renewals, failed payments, switching plans and cancelling."),
      d("billing/pay-as-you-go", "Pay as you go", "Buying credit without a subscription, what it costs and how it combines with plans."),
      d("billing/payments-and-refunds", "Payments, receipts and refunds", "How payments work, receipts and how refunds work."),
      d("billing/limits", "Limits reference", "Every limit in one place: projects, files, tasks, minutes, rates and more."),
    ],
  },
  {
    id: "security",
    title: "Security and privacy",
    docs: [d("security/security-and-privacy", "Security and privacy", "How your account, code, secrets and apps are protected, and how long data is kept.")],
  },
  {
    id: "developers",
    title: "Developers",
    docs: [
      d("developers/api-overview", "API overview", "Base URLs, authentication, request format, errors and rate limits."),
      d("developers/http-api", "HTTP API reference", "Every customer endpoint with its request and response."),
      d("developers/websocket-api", "WebSocket API reference", "Starting and steering AI tasks, and the events you receive."),
      d("developers/error-codes", "Error codes", "What each error code means and what to do about it."),
    ],
  },
  {
    id: "help",
    title: "Help",
    docs: [
      d("help/troubleshooting", "Troubleshooting", "Fixes for the problems people run into most."),
      d("help/faq", "Frequently asked questions", "Short answers to common questions."),
      d("help/support", "Getting help", "The assistant, support requests, bug reports and which plans include a person."),
      d("help/status-and-availability", "Service status and availability", "Capacity limits, maintenance switches and what isn't available yet."),
      d("help/changelog", "Changelog", "What changed in Codaq, newest first."),
    ],
  },
];

export const ALL_DOCS: DocMeta[] = DOC_CATEGORIES.flatMap((c) => c.docs);

const CONTENT_DIR = path.join(process.cwd(), "content", "docs");

/** The article's Markdown with generated tables filled in ("<!-- facts:plans -->" etc.). */
export function loadDoc(slug: string): string {
  const raw = fs.readFileSync(path.join(CONTENT_DIR, `${slug}.md`), "utf8");
  return raw.replace(/<!--\s*facts:([\w-]+)\s*-->/g, (_, name: string) => factTable(name));
}

export function docMeta(slug: string): { doc: DocMeta; category: DocCategory } | null {
  for (const category of DOC_CATEGORIES) {
    const doc = category.docs.find((x) => x.slug === slug);
    if (doc) return { doc, category };
  }
  return null;
}

export function neighbours(slug: string): { prev: DocMeta | null; next: DocMeta | null } {
  const i = ALL_DOCS.findIndex((x) => x.slug === slug);
  return { prev: ALL_DOCS[i - 1] ?? null, next: ALL_DOCS[i + 1] ?? null };
}

/** "Some Heading" → "some-heading" (anchors for headings and the on-page contents). */
export function headingId(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

export interface SearchEntry {
  slug: string;
  title: string;
  summary: string;
  category: string;
  headings: string[];
  text: string;
}

/** Built once at build time and sent to the search box. */
export function searchIndex(): SearchEntry[] {
  return DOC_CATEGORIES.flatMap((c) =>
    c.docs.map((doc) => {
      const md = loadDoc(doc.slug);
      return {
        slug: doc.slug,
        title: doc.title,
        summary: doc.summary,
        category: c.title,
        headings: [...md.matchAll(/^#{2,3}\s+(.+)$/gm)].map((m) => m[1]!.trim()),
        text: md
          .replace(/```[\s\S]*?```/g, " ")
          .replace(/[#>*`|_-]+/g, " ")
          .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
          .replace(/\s+/g, " ")
          .slice(0, 6000),
      };
    }),
  );
}
