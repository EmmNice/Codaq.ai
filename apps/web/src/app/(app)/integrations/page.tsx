"use client";

import { CreditCard, GitBranch as Github, Globe } from "lucide-react";
import { AppShell } from "@/components/app/sidebar";

const ITEMS = [
  { icon: Github, name: "GitHub", body: "Import repositories, push code and open pull requests from any project.", status: "Coming soon" },
  { icon: CreditCard, name: "Stripe", body: "Add payments to the apps you build.", status: "Coming soon" },
  { icon: Globe, name: "Custom domains", body: "Serve published apps from your own domain with free SSL.", status: "Coming soon" },
];

export default function IntegrationsPage() {
  return (
    <AppShell>
      <div className="mx-auto max-w-5xl px-5 pt-20 pb-16 lg:pt-12">
        <h1 className="text-2xl font-bold text-white">Integrations</h1>
        <p className="mt-1 text-sm text-slate">Connect Codaq to the tools you use.</p>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {ITEMS.map(({ icon: Icon, name, body, status }) => (
            <div key={name} className="card p-5">
              <div className="flex items-center justify-between">
                <Icon className="size-6 text-pink" />
                <span className="rounded-full border border-line px-2 py-0.5 text-[11px] text-slate">{status}</span>
              </div>
              <h2 className="mt-4 font-semibold text-white">{name}</h2>
              <p className="mt-1 text-sm text-slate">{body}</p>
            </div>
          ))}
        </div>
      </div>
    </AppShell>
  );
}
