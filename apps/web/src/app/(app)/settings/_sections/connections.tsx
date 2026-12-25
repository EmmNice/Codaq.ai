"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { Alert, cn, Spinner } from "@codaq/ui";
import { GitHostIcon } from "@/components/app/git-icons";
import { GIT_INFO, integrationsApi, PROVIDER_INFO, type Connected } from "@/lib/integrations";
import { timeAgo } from "@/lib/time";
import { Panel } from "./ui";

export function ConnectionsSection() {
  const [connected, setConnected] = useState<Connected[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    integrationsApi
      .list()
      .then((r) => setConnected(r.connected))
      .catch((e) => setError((e as Error).message));
  }, []);
  const rows = [
    ...(["github", "gitlab"] as const).map((id) => ({
      id,
      label: GIT_INFO[id].label,
      kind: "Git — import repositories",
      icon: <GitHostIcon host={id} className="size-4" />,
    })),
    ...(["vercel", "netlify", "railway"] as const).map((id) => ({
      id,
      label: PROVIDER_INFO[id].label,
      kind: "Hosting — deploy projects",
      icon: <ExternalLink className="size-4" />,
    })),
  ];
  return (
    <Panel
      title="Connected accounts"
      description="Accounts Codaq can use on your behalf. Tokens are stored encrypted and never shown again."
      footer={
        <Link href="/integrations" className="btn-outline px-4 py-2">
          Manage connections
        </Link>
      }
    >
      {error ? (
        <Alert>{error}</Alert>
      ) : !connected ? (
        <Spinner />
      ) : (
        <ul className="divide-y divide-line-soft rounded-xl border border-line-soft">
          {rows.map((r) => {
            const c = connected.find((x) => x.provider === r.id);
            return (
              <li key={r.id} className="flex items-center gap-3 px-4 py-3">
                <span className="text-slate-2">{r.icon}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-white">{r.label}</p>
                  <p className="truncate text-xs text-slate">
                    {c
                      ? `${c.account} · connected ${timeAgo(c.connectedAt)}`
                      : r.kind}
                  </p>
                </div>
                <span
                  className={cn(
                    "rounded-full px-2.5 py-0.5 text-xs font-medium",
                    c
                      ? "bg-success/15 text-success"
                      : "bg-white/[0.06] text-slate",
                  )}
                >
                  {c ? "Connected" : "Not connected"}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
