"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Search } from "lucide-react";
import { Shell } from "@/components/shell";
import { Card, ErrorNote, LoadMore, Pill, Table, Td, ago, inputClass, num, usd, usePaged } from "@/components/ui";
import { adminApi, type UserSummary } from "@/lib/admin-api";

export default function UsersPage() {
  return (
    <Suspense>
      <UsersFromUrl />
    </Suspense>
  );
}

// ?q= comes from the header search; keying on it restarts the search when it changes.
function UsersFromUrl() {
  const initial = useSearchParams().get("q")?.trim() ?? "";
  return <Users key={initial} initial={initial} />;
}

function Users({ initial }: { initial: string }) {
  const [q, setQ] = useState(initial);
  const [filters, setFilters] = useState({ q: initial, status: "", plan: "" });
  const { items, cursor, error, loading, more } = usePaged<UserSummary>(
    async (c) => {
      const r = await adminApi.users({ ...filters, cursor: c });
      return { items: r.users, cursor: r.cursor };
    },
    [filters],
  );

  return (
    <Shell title="Customers">
      <ErrorNote error={error} />
      <Card>
        <form
          className="flex flex-wrap items-center gap-3 border-b border-line-soft p-4"
          onSubmit={(e) => {
            e.preventDefault();
            setFilters((f) => ({ ...f, q: q.trim() }));
          }}
        >
          <label className="relative min-w-0 flex-1 basis-64">
            <span className="sr-only">Search customers</span>
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, username, email or customer ID" className={`${inputClass} pl-9`} />
          </label>
          <select aria-label="Status" value={filters.status} onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))} className={`${inputClass} w-auto`}>
            <option value="">All statuses</option>
            {["ACTIVE", "FLAGGED_FOR_FRAUD", "PAUSED", "SUSPENDED", "BANNED"].map((s) => (
              <option key={s} value={s}>
                {s.replace(/_/g, " ").toLowerCase()}
              </option>
            ))}
          </select>
          <select aria-label="Plan" value={filters.plan} onChange={(e) => setFilters((f) => ({ ...f, plan: e.target.value }))} className={`${inputClass} w-auto`}>
            <option value="">All plans</option>
            {["FREE", "PAYG", "PRO", "SCALE", "TEAM"].map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
          <button type="submit" className="btn-outline px-4 py-2 text-xs">
            Search
          </button>
        </form>
        <Table head={["User", "Status", "Plan", "Balance", "Charged (lifetime)", "Prompts", "Joined"]} empty={!loading && items.length === 0 && "No customers match."} minWidth={760}>
          {items.map((u) => (
            <tr key={u.sub} className="hover:bg-white/[0.02]">
              <Td>
                <Link href={`/users/view?sub=${encodeURIComponent(u.sub)}`} className="text-white hover:text-accent-300">
                  {u.email}
                </Link>
                <p className="font-mono text-[11px] text-slate">{u.customerId ?? "no ID yet"}</p>
              </Td>
              <Td>
                <Pill value={u.status} />
              </Td>
              <Td>{u.plan}</Td>
              <Td mono>{usd(u.balanceMicro, 4)}</Td>
              <Td mono>{usd(u.lifetimeSpendMicro, 4)}</Td>
              <Td mono>{num(u.promptCount)}</Td>
              <Td className="text-xs text-slate">{ago(u.createdAt)}</Td>
            </tr>
          ))}
        </Table>
        <LoadMore cursor={cursor} loading={loading} onClick={() => void more()} />
        <p className="border-t border-line-soft px-4 py-2 text-[11px] text-slate">
          {items.length} shown. Customer accounts are separate from staff accounts, even with the same email.
        </p>
      </Card>
    </Shell>
  );
}
