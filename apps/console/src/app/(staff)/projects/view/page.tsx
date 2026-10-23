"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { Shell } from "@/components/shell";
import { Card, ErrorNote, KV, Loading, Pill, Table, Td, when, useLoad } from "@/components/ui";
import { adminApi } from "@/lib/admin-api";

function ProjectView() {
  const params = useSearchParams();
  const sub = params.get("sub") ?? "";
  const id = params.get("id") ?? "";
  const { data, error, loading } = useLoad(() => adminApi.project(sub, id), [sub, id]);
  const p = data?.project;

  return (
    <Shell
      title={p?.name ?? "Project"}
      actions={
        <Link href="/projects" className="btn-ghost px-2.5 py-1.5 text-xs">
          <ArrowLeft className="size-3.5" /> All projects
        </Link>
      }
    >
      <ErrorNote error={error} />
      <Loading show={!data && loading}>
        {data && p && (
          <div className="space-y-4">
            <Card title="Project">
              <KV
                items={[
                  [
                    "Owner",
                    <Link key="o" href={`/users/view?sub=${encodeURIComponent(p.sub)}`} className="text-accent-300 hover:underline">
                      {p.ownerEmail ?? p.sub}
                    </Link>,
                  ],
                  ["Version", `v${p.version}`],
                  ["Files", p.fileCount ?? "—"],
                  [
                    "Published",
                    p.publishedUrl ? (
                      <a key="u" href={p.publishedUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-accent-300">
                        {p.publishedUrl} <ExternalLink className="size-3" />
                      </a>
                    ) : (
                      "no"
                    ),
                  ],
                  ["Created", when(p.createdAt)],
                  ["Updated", when(p.updatedAt)],
                  ["Project ID", <span key="i" className="font-mono text-xs">{p.projectId}</span>],
                  ["Deployed to", Object.keys(p.deployments).join(", ") || "—"],
                ]}
              />
            </Card>

            <Card title={`AI requests (${data.generations.length} most recent)`}>
              <Table head={["When", "Request", "Mode", "Model", "Files", "Build"]} empty={data.generations.length === 0 && "No AI requests."} minWidth={720}>
                {data.generations.map((g) => (
                  <tr key={g.key}>
                    <Td className="text-xs whitespace-nowrap">{when(g.createdAt)}</Td>
                    <Td className="max-w-sm">
                      <p className="line-clamp-2 text-white">{g.prompt}</p>
                    </Td>
                    <Td className="text-xs">{g.mode ?? "—"}</Td>
                    <Td className="text-xs">{g.model}</Td>
                    <Td mono>{g.files}</Td>
                    <Td>{g.build && g.build !== "not-applicable" ? <Pill value={g.build} /> : <span className="text-xs text-slate">—</span>}</Td>
                  </tr>
                ))}
              </Table>
            </Card>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card title={`Deploy history (${data.deploys.length})`}>
                <Table head={["When", "Provider", "Status", "Result"]} empty={data.deploys.length === 0 && "Never deployed."} minWidth={520}>
                  {data.deploys.map((d, i) => (
                    <tr key={i}>
                      <Td className="text-xs whitespace-nowrap">{when(d.createdAt)}</Td>
                      <Td className="capitalize">{d.provider}</Td>
                      <Td>
                        <Pill value={d.status} />
                      </Td>
                      <Td className="text-xs break-all">{d.url ?? <span className="text-danger">{d.error}</span>}</Td>
                    </tr>
                  ))}
                </Table>
              </Card>
              <Card title={`Code runs (${data.runs.length})`}>
                <Table head={["Started", "Language", "Status", "Minutes", "Reason"]} empty={data.runs.length === 0 && "Never run."} minWidth={520}>
                  {data.runs.map((r) => (
                    <tr key={r.runId}>
                      <Td className="text-xs whitespace-nowrap">{when(r.startedAt)}</Td>
                      <Td className="font-mono text-xs">{r.language}</Td>
                      <Td>
                        <Pill value={r.status} />
                      </Td>
                      <Td mono>{r.minutes ?? "—"}</Td>
                      <Td className="text-xs text-slate">{r.stopReason ?? "—"}</Td>
                    </tr>
                  ))}
                </Table>
              </Card>
            </div>
          </div>
        )}
      </Loading>
    </Shell>
  );
}

export default function ProjectViewPage() {
  return (
    <Suspense>
      <ProjectView />
    </Suspense>
  );
}
