import type { Metadata } from "next";
import Link from "next/link";
import { Cloud, Database, Globe, KeyRound, Lock, Network, Rocket, ScanSearch, Server, ShieldCheck, Terminal, Users } from "lucide-react";
import { FeatureSection, type FeatureItem } from "@/components/marketing/feature-grid";
import { MarketingPage } from "@/components/marketing/page-shell";

export const metadata: Metadata = { title: "Platform", description: "Databases, backends, secrets, hosting, deploys, team workspaces and security for the apps you build with Codaq." };

const RUN: FeatureItem[] = [
  { icon: Database, title: "Managed databases", body: "When your app needs to store data, the agent gives the project its own PostgreSQL-compatible database, writes the connection code and sets the credentials for you. No database to install or manage.", points: ["One database per project", "Short-lived credentials, no long-lived passwords", "Billed by use; an idle database costs very little"] },
  { icon: Terminal, title: "Run real backends", body: "Python (FastAPI, Flask), Node.js (Express, Fastify, Koa, Hono) and Go servers run in a private container from the Console tab, with your environment variables and a private link to try them." },
  { icon: KeyRound, title: "Secrets done properly", body: "API keys and environment variables are encrypted, tied to your account and project, never shown in full again, and passed only to your runs and deploys." },
];

const SHIP: FeatureItem[] = [
  { icon: Globe, title: "Publish in one click", body: "Put your app on a public HTTPS address. Codaq checks it builds, renders and has no leaked keys before it goes live. Publish again to update it at the same address." },
  { icon: Rocket, title: "Deploy to your own cloud", body: "Connect Vercel, Netlify or Railway and deploy from the project. Codaq creates the project there and sets your variables; the code and hosting are in your account." },
  { icon: Cloud, title: "No lock-in", body: "Download your code at any time and run it anywhere. Your projects are standard React, Python, Node and Go." },
];

const SECURE: FeatureItem[] = [
  { icon: Server, title: "Isolated workspaces", body: "The agent runs your code in single-use containers that have no access to your Codaq account or to our systems." },
  { icon: Network, title: "Restricted network", body: "Workspaces can reach package registries but not the open internet, which stops generated code from sending your data anywhere." },
  { icon: ScanSearch, title: "Code scanning", body: "Every file the agent writes is checked for leaked keys, injection, unsafe HTML, insecure cookies, weak password hashing and more. Serious findings are fixed and block publishing." },
  { icon: Lock, title: "Account protection", body: "Two-factor sign-in with an authenticator app, sign-out of every device, and protection against bulk and duplicate sign-ups." },
  { icon: ShieldCheck, title: "Safety screening", body: "Requests are screened for prompt attacks and abuse, and anything that looks like a password, key or card number is removed before the AI sees it." },
  { icon: Users, title: "Team workspaces", body: "Group projects in workspaces and, on Scale and Team, invite collaborators as Admin, Developer or Viewer. Viewers are free, and only the owner can make admins or delete the workspace." },
];

const STACKS = [
  ["React web apps (JavaScript or TypeScript, Tailwind, React Router)", "Yes", "Runs in the preview", "Codaq hosting, Vercel, Netlify"],
  ["Plain HTML, CSS and JavaScript sites", "Yes", "Runs in the preview", "Codaq hosting"],
  ["Python APIs (FastAPI, Flask)", "No", "Yes", "Railway (project set up for you)"],
  ["Node.js APIs (Express, Fastify, Koa, Hono)", "No", "Yes", "Vercel, Railway (project set up for you)"],
  ["Go APIs (net/http, Gin, Echo)", "No", "Yes", "Railway (project set up for you)"],
  ["Next.js", "No", "No", "Vercel builds it"],
  ["Django, Vue, Java, Kotlin, Rust", "No", "No", "Download and host anywhere"],
] as const;

export default function PlatformPage() {
  return (
    <MarketingPage eyebrow="Platform" title="Everything your app needs to run" intro="Building is only half of it. Codaq gives your apps a database, a place to run backends, safe handling of secrets and a way to go live, with security built in from the start.">
      <div className="mt-16">
        <FeatureSection id="run" eyebrow="Run" title="Data, backends and secrets" intro="The parts of a real app that usually take a day to set up, handled by the agent in minutes." items={RUN} />
        <FeatureSection id="ship" eyebrow="Ship" title="Go live your way" intro="Host with Codaq, or deploy to your own account with the providers you already use." items={SHIP} />
        <FeatureSection id="secure" eyebrow="Security" title="Secure by design" intro="Generated code is treated as untrusted from the first line, and your account and secrets are protected at every step." items={SECURE} />
        <section className="border-t border-line-soft py-20">
          <div className="mx-auto max-w-6xl px-5">
            <p className="eyebrow">Supported stacks</p>
            <h2 className="mt-3 text-3xl font-medium tracking-tight text-white sm:text-4xl">What you can build and run</h2>
            <div className="mt-8 overflow-x-auto rounded-2xl border border-line">
              <table className="w-full text-left text-sm">
                <thead className="bg-charcoal-2 text-xs text-slate-2">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Stack</th>
                    <th className="px-4 py-3 font-semibold">Live preview</th>
                    <th className="px-4 py-3 font-semibold">Run in the Console</th>
                    <th className="px-4 py-3 font-semibold">Deploy</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft">
                  {STACKS.map(([stack, preview, run, deploy]) => (
                    <tr key={stack}>
                      <td className="px-4 py-3 text-white">{stack}</td>
                      <td className="px-4 py-3 text-slate-2">{preview}</td>
                      <td className="px-4 py-3 text-slate-2">{run}</td>
                      <td className="px-4 py-3 text-slate-2">{deploy}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-4 text-sm text-slate">
              More detail in the <Link href="/docs/building/running-code" className="text-pink hover:underline">documentation</Link> and our <Link href="/docs/security/security-and-privacy" className="text-pink hover:underline">security overview</Link>.
            </p>
          </div>
        </section>
      </div>
    </MarketingPage>
  );
}
