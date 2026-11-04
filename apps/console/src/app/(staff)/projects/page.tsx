"use client";

import Link from "next/link";
import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { Alert } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, LoadMore, Metric, MetricGrid, Pill, ReasonDialog, Table, Tabs, Td, ago, num, when, usePaged } from "@/components/ui";
import { adminApi, can, type Deployment, type ProjectRow, type PublishedApp } from "@/lib/admin-api";

const projectHref = (sub: string, id: string) => `/projects/view?sub=${encodeURIComponent(sub)}&id=${encodeURIComponent(id)}`;

function Projects() {
  const { items, cursor, error, loading, more } = usePaged<ProjectRow>(async (c) => {
    const r = await adminApi.projects({ cursor: c });
    return { items: r.projects, cursor: r.cursor };
  }, []);
  return (
    <Card>
      <ErrorNote error={error} />
      <Table head={["Project", "Version", "Files", "Published", "Deployed to", "Updated", "Created"]} empty={!loading && items.length === 0 && "No projects yet."} minWidth={820}>
        {items.map((p) => (
          <tr key={p.projectId} className="hover:bg-white/[0.02]">
            <Td>
              <Link href={projectHref(p.sub, p.projectId)} className="text-white hover:text-accent-300">
                {p.name}
              </Link>
              {p.deleted && <span className="ml-2 text-[11px] text-danger">deleted</span>}
            </Td>
            <Td mono>v{p.version}</Td>
            <Td mono>{p.fileCount ?? "—"}</Td>
            <Td>
              {p.publishedUrl ? (
                <a href={p.publishedUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs text-accent-300">
                  Live <ExternalLink className="size-3" />
                </a>
              ) : (
                <span className="text-xs text-slate">—</span>
              )}
            </Td>
            <Td className="text-xs">{p.deployments.join(", ") || "—"}</Td>
            <Td className="text-xs text-slate">{ago(p.updatedAt)}</Td>
            <Td className="text-xs text-slate">{when(p.createdAt)}</Td>
          </tr>
        ))}
      </Table>
      <LoadMore cursor={cursor} loading={loading} onClick={() => void more()} />
    </Card>
  );
}

function Deployments() {
  const [stats, setStats] = useState<{ total: number; succeeded: number; failed: number } | null>(null);
  const { items, cursor, error, loading, more } = usePaged<Deployment>(async (c) => {
    const r = await adminApi.deployments({ cursor: c });
    setStats(r.last30d);
    return { items: r.deployments, cursor: r.cursor };
  }, []);
  return (
    <div className="space-y-4">
      {stats && (
        <MetricGrid>
          <Metric label="Deploys (30 days)" value={num(stats.total)} />
          <Metric label="Succeeded" value={num(stats.succeeded)} tone="good" />
          <Metric label="Failed" value={num(stats.failed)} tone={stats.failed ? "warn" : undefined} />
          <Metric label="Success rate" value={stats.total ? `${Math.round((stats.succeeded / stats.total) * 100)}%` : "—"} />
        </MetricGrid>
      )}
      <Card>
        <ErrorNote error={error} />
        <Table head={["When", "Project", "Provider", "Status", "Result"]} empty={!loading && items.length === 0 && "No deploys yet. Customers deploy to their own Vercel, Netlify or Railway accounts."} minWidth={760}>
          {items.map((d, i) => (
            <tr key={`${d.createdAt}-${i}`}>
              <Td className="text-xs whitespace-nowrap">{when(d.createdAt)}</Td>
              <Td>
                <Link href={projectHref(d.sub, d.projectId)} className="text-white hover:text-accent-300">
                  {d.projectName ?? d.projectId}
                </Link>
              </Td>
              <Td className="capitalize">{d.provider}</Td>
              <Td>
                <Pill value={d.status} />
              </Td>
              <Td className="max-w-md text-xs">
                {d.url ? (
                  <a href={d.url} target="_blank" rel="noreferrer noopener" className="break-all text-accent-300">
                    {d.url}
                  </a>
                ) : (
                  <span className="break-words text-danger">{d.error ?? "—"}</span>
                )}
                {d.mode && <span className="ml-2 text-slate">({d.mode})</span>}
              </Td>
            </tr>
          ))}
        </Table>
        <LoadMore cursor={cursor} loading={loading} onClick={() => void more()} />
      </Card>
    </div>
  );
}

function Published() {
  const { staff } = useStaff();
  const [target, setTarget] = useState<PublishedApp | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { items, cursor, error, loading, more, reload } = usePaged<PublishedApp>(async (c) => {
    const r = await adminApi.published({ cursor: c });
    return { items: r.apps, cursor: r.cursor };
  }, []);
  return (
    <Card>
      <ErrorNote error={error} />
      {notice && (
        <div className="p-4 pb-0">
          <Alert kind="success">{notice}</Alert>
        </div>
      )}
      <Table head={["App", "Address", "Published", "Size", ""]} empty={!loading && items.length === 0 && "No apps published on Codaq hosting."} minWidth={720}>
        {items.map((a) => (
          <tr key={a.projectId}>
            <Td>
              <Link href={projectHref(a.sub, a.projectId)} className="text-white hover:text-accent-300">
                {a.projectName ?? a.slug}
              </Link>
            </Td>
            <Td className="text-xs">
              <a href={a.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 break-all text-accent-300">
                {a.url} <ExternalLink className="size-3 shrink-0" />
              </a>
            </Td>
            <Td className="text-xs text-slate">{when(a.publishedAt)}</Td>
            <Td mono>{a.bytes ? `${Math.round(a.bytes / 1024)} KB` : "—"}</Td>
            <Td>
              {can.unpublish(staff.role) && (
                <button type="button" className="btn-ghost px-2 py-1 text-xs text-danger" onClick={() => setTarget(a)}>
                  Take down
                </button>
              )}
            </Td>
          </tr>
        ))}
      </Table>
      <LoadMore cursor={cursor} loading={loading} onClick={() => void more()} />
      <ReasonDialog
        open={Boolean(target)}
        title="Take this app offline?"
        description={
          <>
            <span className="break-all">{target?.url}</span> stops working right away (cached copies expire within a minute). The customer&apos;s project is kept and they can publish again.
          </>
        }
        confirmLabel="Take down"
        danger
        onClose={() => setTarget(null)}
        onConfirm={async (reason) => {
          await adminApi.unpublish(target!.sub, target!.projectId, reason);
          setNotice("App taken offline. The action is in the audit log.");
          await reload();
        }}
      />
    </Card>
  );
}

export default function ProjectsPage() {
  const [tab, setTab] = useState<"projects" | "deployments" | "published">("projects");
  return (
    <Shell
      title="Projects & deployments"
      actions={
        <Tabs
          value={tab}
          options={[
            { id: "projects", label: "Projects" },
            { id: "deployments", label: "Deployments" },
            { id: "published", label: "Published apps" },
          ]}
          onChange={setTab}
        />
      }
    >
      {tab === "projects" ? <Projects /> : tab === "deployments" ? <Deployments /> : <Published />}
    </Shell>
  );
}
