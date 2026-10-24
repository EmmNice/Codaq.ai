"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Alert } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, LoadMore, Pill, ReasonDialog, RefreshButton, Table, Tabs, Td, day, money, usePaged } from "@/components/ui";
import { adminApi, can, type SubscriptionAction, type SubscriptionFilter, type SubscriptionRow } from "@/lib/admin-api";

const TABS: { id: SubscriptionFilter; label: string }[] = [
  { id: "attention", label: "Needs attention" },
  { id: "active", label: "Active" },
  { id: "past_due", label: "Past due" },
  { id: "ended", label: "Ended" },
  { id: "all", label: "All" },
];

type Kind = SubscriptionAction["action"];
const ACTIONS: Record<Kind, { label: string; title: (s: SubscriptionRow) => string; description: string; danger?: boolean }> = {
  CANCEL_AT_PERIOD_END: {
    label: "Stop renewal",
    title: (s) => `Stop renewal for ${s.email}?`,
    description: "Only do this when the customer asked in writing (ticket or email); put the ticket in the reason. The plan stays active until the end of the current period, then ends. No further charges.",
  },
  RESUME: { label: "Resume", title: (s) => `Resume renewal for ${s.email}?`, description: "The card on file is charged again at the end of the current period." },
  END_NOW: {
    label: "End now",
    title: (s) => `End ${s.email}'s plan now?`,
    description: "Only when the customer asked in writing. The plan ends immediately: plan credit is removed and the account moves to Free (or Pay as you go if it has bought credit left). Nothing is refunded unless you tick the box below.",
    danger: true,
  },
  REFUND: { label: "Refund last payment", title: (s) => `Refund ${s.email}'s last payment?`, description: "The full last payment goes back to the customer's card. The plan itself is not changed.", danger: true },
};

const live = (s: SubscriptionRow) => s.status === "active" || s.status === "past_due";

export default function SubscriptionsPage() {
  return (
    <Suspense>
      <Subscriptions />
    </Suspense>
  );
}

function Subscriptions() {
  const { staff } = useStaff();
  const allowed = can.has(staff.role, "billing:read");
  const canWrite = can.writeBilling(staff.role);
  const fromUrl = useSearchParams().get("filter");
  const [tab, setTab] = useState<SubscriptionFilter>(TABS.some((t) => t.id === fromUrl) ? (fromUrl as SubscriptionFilter) : "attention");
  const [action, setAction] = useState<{ kind: Kind; row: SubscriptionRow } | null>(null);
  const [refund, setRefund] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const { items, cursor, error, loading, reload, more } = usePaged<SubscriptionRow>(
    async (c) => {
      if (!allowed) return { items: [], cursor: null };
      const r = await adminApi.subscriptions({ filter: tab, cursor: c });
      return { items: r.subscriptions, cursor: r.cursor };
    },
    [allowed, tab],
  );

  if (!allowed) {
    return (
      <Shell title="Subscriptions">
        <Alert kind="info">Your role doesn&apos;t include billing.</Alert>
      </Shell>
    );
  }

  const open = (kind: Kind, row: SubscriptionRow) => {
    setRefund(false);
    setNotice(null);
    setAction({ kind, row });
  };
  const btn = "rounded-md border px-2 py-1 text-[11px] whitespace-nowrap";

  return (
    <Shell title="Subscriptions" actions={<RefreshButton onClick={() => void reload()} loading={loading} />}>
      <ErrorNote error={error} />
      <div className="space-y-4">
        <p className="text-xs text-slate-2">Codaq never cancels a plan by itself: closing an account doesn&apos;t stop renewal unless the customer ticked &ldquo;cancel renewal&rdquo;. Cancel or refund only when the customer asks in writing. Suspended and banned accounts aren&apos;t charged; their renewal waits.</p>
        {notice && <Alert kind="success">{notice}</Alert>}
        <Tabs value={tab} options={TABS} onChange={setTab} />
        <Card>
          <Table
            head={["Customer", "Plan", "Status", "Amount", "Renews / ends", "Card", ...(canWrite ? [""] : [])]}
            empty={!loading && items.length === 0 && (tab === "attention" ? "Nothing needs a look." : "No subscriptions.")}
            minWidth={canWrite ? 1080 : 900}
          >
            {items.map((s) => (
              <tr key={s.sub} className="hover:bg-white/[0.02]">
                <Td>
                  <Link href={`/users/view?sub=${encodeURIComponent(s.sub)}`} className="text-white hover:text-accent-300">
                    {s.email}
                  </Link>
                  <p className="font-mono text-[11px] text-slate">{s.customerId ?? (s.accountStatus === "DELETED" ? "account deleted" : "no ID yet")}</p>
                  {s.flags.length > 0 && (
                    <ul className="mt-1.5 flex flex-wrap gap-1">
                      {s.flags.map((f) => (
                        <li key={f} className="inline-flex items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-[11px] text-warning">
                          <AlertTriangle className="size-3" /> {f}
                        </li>
                      ))}
                    </ul>
                  )}
                </Td>
                <Td className="text-xs">
                  <span className="text-white">{s.planName}</span>
                  <p className="text-slate">{s.interval}</p>
                </Td>
                <Td>
                  <Pill value={s.status} />
                  {s.status === "past_due" && s.lastError && <p className="mt-1 max-w-[200px] text-[11px] text-slate" title={s.lastError}>{s.lastError}</p>}
                </Td>
                <Td mono>{money(s.amountMinor, s.currency)}</Td>
                <Td className="text-xs whitespace-nowrap">
                  <span className="text-white">{day(s.currentPeriodEnd)}</span>
                  <p className="text-slate">{!live(s) ? s.status : s.cancelAtPeriodEnd ? "ends, won't renew" : "renews"}</p>
                </Td>
                <Td className="text-xs whitespace-nowrap">
                  {s.card ? (
                    <>
                      <span className="text-white capitalize">{s.card.brand}</span> ···· {s.card.last4}
                      <p className="text-slate">
                        exp {String(s.card.expMonth).padStart(2, "0")}/{String(s.card.expYear).slice(-2)}
                      </p>
                    </>
                  ) : (
                    <span className="text-slate">no card</span>
                  )}
                </Td>
                {canWrite && (
                  <Td>
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {live(s) && !s.cancelAtPeriodEnd && (
                        <button type="button" className={`${btn} border-line text-slate-2 hover:text-white`} onClick={() => open("CANCEL_AT_PERIOD_END", s)}>
                          Stop renewal
                        </button>
                      )}
                      {live(s) && s.cancelAtPeriodEnd && (
                        <button type="button" className={`${btn} border-line text-slate-2 hover:text-white`} onClick={() => open("RESUME", s)}>
                          Resume
                        </button>
                      )}
                      {s.status !== "ended" && (
                        <button type="button" className={`${btn} border-danger/40 text-danger hover:bg-danger/10`} onClick={() => open("END_NOW", s)}>
                          End now
                        </button>
                      )}
                      {s.lastPaidAt && (
                        <button type="button" className={`${btn} border-danger/40 text-danger hover:bg-danger/10`} onClick={() => open("REFUND", s)}>
                          Refund
                        </button>
                      )}
                    </div>
                  </Td>
                )}
              </tr>
            ))}
          </Table>
          <LoadMore cursor={cursor} loading={loading} onClick={() => void more()} />
          <p className="border-t border-line-soft px-4 py-2 text-[11px] text-slate">
            {items.length} shown. Payments are taken by Paystack; every action here is saved to the audit log.
          </p>
        </Card>
      </div>

      <ReasonDialog
        open={Boolean(action)}
        title={action ? ACTIONS[action.kind].title(action.row) : ""}
        description={
          action && (
            <>
              <p>{ACTIONS[action.kind].description}</p>
              {action.kind === "END_NOW" && action.row.lastPaidAt && (
                <label className="mt-3 flex items-center gap-2 text-xs text-slate-2">
                  <input type="checkbox" checked={refund} onChange={(e) => setRefund(e.target.checked)} /> Refund the last payment ({money(action.row.amountMinor, action.row.currency)})
                </label>
              )}
            </>
          )
        }
        confirmLabel={action ? ACTIONS[action.kind].label : ""}
        danger={action ? ACTIONS[action.kind].danger : false}
        onClose={() => setAction(null)}
        onConfirm={async (reason) => {
          if (!action) return;
          const { kind, row } = action;
          const body: SubscriptionAction = kind === "END_NOW" ? { action: kind, reason, refundLastPayment: refund } : { action: kind, reason };
          const r = await adminApi.subscriptionAction(row.sub, body);
          setNotice(`${ACTIONS[kind].label}: done for ${row.email}${r.refunded ? " (refund issued)" : ""}.`);
          await reload();
        }}
      />
    </Shell>
  );
}
