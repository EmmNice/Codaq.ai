"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Search } from "lucide-react";
import { formatUsd } from "@codaq/core";
import { Alert, Spinner } from "@codaq/ui";
import { Card, Shell, StatusPill } from "@/components/shell";
import { adminApi, type UserSummary } from "@/lib/admin-api";

const STATUSES = ["", "ACTIVE", "FLAGGED_FOR_FRAUD", "SUSPENDED", "BANNED"];

export default function UsersPage() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (opts: { q?: string; status?: string; cursor?: string; append?: boolean }) => {
    setLoading(true);
    setError(null);
    try {
      const r = await adminApi.users({ q: opts.q || undefined, status: opts.status || undefined, cursor: opts.cursor });
      setUsers((prev) => (opts.append ? [...prev, ...r.users] : r.users));
      setCursor(r.cursor);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Initial load; state updates happen after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load({});
  }, [load]);

  return (
    <Shell title="Users">
      <Card>
        <form
          className="flex flex-wrap items-center gap-3 border-b border-line-soft p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void load({ q: q.trim(), status });
          }}
        >
          <div className="relative min-w-64 flex-1">
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Email address or user ID"
              aria-label="Search users"
              className="w-full rounded-lg border border-line bg-obsidian py-2 pr-3 pl-9 text-white outline-none focus:border-pink/60"
            />
          </div>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              void load({ q: q.trim(), status: e.target.value });
            }}
            aria-label="Filter by status"
            className="rounded-lg border border-line bg-obsidian px-3 py-2 text-white outline-none focus:border-pink/60"
          >
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s ? s.replace(/_/g, " ").toLowerCase() : "All statuses"}
              </option>
            ))}
          </select>
          <button type="submit" className="btn-outline px-4 py-2 text-xs">
            Search
          </button>
        </form>
        {error && (
          <div className="p-4">
            <Alert>{error}</Alert>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left">
            <thead className="text-xs text-slate">
              <tr className="border-b border-line-soft">
                <th className="px-4 py-2.5 font-medium">User</th>
                <th className="px-4 py-2.5 font-medium">Plan</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 text-right font-medium">Balance</th>
                <th className="px-4 py-2.5 text-right font-medium">Charged</th>
                <th className="px-4 py-2.5 text-right font-medium">Prompts</th>
                <th className="px-4 py-2.5 font-medium">Joined</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {users.map((u) => (
                <tr key={u.sub} className="text-slate-2 transition hover:bg-white/[0.03]">
                  <td className="px-4 py-2.5">
                    <Link href={`/users/view?sub=${encodeURIComponent(u.sub)}`} className="text-white hover:text-pink">
                      {u.email}
                    </Link>
                    <p className="font-mono text-[11px] text-slate">{u.signupIp ?? "—"}</p>
                  </td>
                  <td className="px-4 py-2.5">{u.plan}</td>
                  <td className="px-4 py-2.5">
                    <StatusPill value={u.status} />
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono">{formatUsd(u.balanceMicro)}</td>
                  <td className="px-4 py-2.5 text-right font-mono">{formatUsd(u.lifetimeSpendMicro, { precision: 4 })}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{u.promptCount}</td>
                  <td className="px-4 py-2.5 text-xs whitespace-nowrap">{new Date(u.createdAt).toLocaleDateString()}</td>
                </tr>
              ))}
              {!loading && users.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate">
                    No users match.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="flex justify-center border-t border-line-soft p-3">
          {loading ? (
            <Spinner />
          ) : cursor ? (
            <button type="button" className="btn-ghost text-xs" onClick={() => void load({ q, status, cursor, append: true })}>
              Load more
            </button>
          ) : (
            <span className="text-xs text-slate">{users.length} shown</span>
          )}
        </div>
      </Card>
    </Shell>
  );
}
