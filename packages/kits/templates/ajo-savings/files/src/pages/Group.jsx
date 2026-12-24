import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Badge, Button, Card, ErrorNote, Field, Input, Money, Select, Spinner } from "../components/ui.jsx";
import { getGroup, recordContribution, recordPayout, saveBank, startGroup } from "../lib/ajo-api.js";
import { startCheckout } from "../lib/payments.js";
import { NIGERIAN_BANKS, possibleBanks } from "../../shared/validation.js";

export default function Group({ user }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [d, setD] = useState(null);
  const [error, setError] = useState(null);
  const [bank, setBank] = useState({ bankCode: "", accountNumber: "", accountName: "" });
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => getGroup(id).then(setD, setError);
  useEffect(() => void load(), [id]);
  const run = async (fn) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (r?.group) setD(r);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  if (!d) return error ? <ErrorNote error={error} /> : <Spinner />;
  const { group, members, current, isOrganizer, ledger, payouts } = d;
  const me = members.find((m) => m.userId === user.id);
  const name = (uid) => members.find((m) => m.userId === uid)?.name ?? "Member";
  const iPaid = current?.paid.includes(user.id);
  const suggestions = bank.accountNumber.length === 10 ? possibleBanks(bank.accountNumber) : [];

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{group.name}</h1>
        <p className="text-slate-600"><Money minor={group.contributionMinor} /> each · {members.length} member{members.length === 1 ? "" : "s"}</p>
      </div>
      <ErrorNote error={error} />

      {group.status === "forming" && (
        <Card className="space-y-3">
          <p className="font-semibold">Waiting for members ({members.length}/{group.membersMax})</p>
          {isOrganizer ? (
            <>
              <p className="text-sm">Share this invite code: <strong className="font-mono text-lg tracking-widest">{group.inviteCode}</strong></p>
              <Button loading={busy} disabled={members.length < 2} onClick={() => run(() => startGroup(group.id, "random"))}>Start and draw the payout order</Button>
            </>
          ) : <p className="text-sm text-slate-600">The organizer will start the group and draw the payout order.</p>}
        </Card>
      )}

      {current && (
        <Card className="space-y-3">
          <div className="flex items-center justify-between"><p className="font-semibold">Round {current.round}</p><Badge tone="blue">Due {current.dueDate}</Badge></div>
          <p className="text-sm">This round pays <Money minor={current.payoutMinor} className="font-semibold" /> to <strong>{name(current.recipient)}</strong>.</p>
          <p className="text-sm text-slate-600">{current.paid.length} of {members.length} paid.</p>
          {!iPaid ? <Button loading={busy} onClick={() => run(() => startCheckout({ purpose: "contribution", purposeId: `${group.id}.${current.round}`, navigate }))}>Pay my contribution</Button> : <Badge tone="green">You've paid this round</Badge>}
          {isOrganizer && current.paid.length === members.length && (
            <div className="space-y-2 border-t border-slate-200 pt-3">
              <p className="text-sm">Everyone has paid. Send the payout to {name(current.recipient)}, then record the transfer reference.</p>
              <Input aria-label="Transfer reference" placeholder="Transfer reference" value={ref} onChange={(e) => setRef(e.target.value)} />
              <Button loading={busy} onClick={() => run(() => recordPayout(group.id, { reference: ref }))}>Record payout</Button>
            </div>
          )}
        </Card>
      )}

      <Card className="space-y-2">
        <h2 className="font-semibold">Members and payout order</h2>
        {members.map((m) => (
          <div key={m.userId} className="flex items-center justify-between gap-2 text-sm">
            <span>{m.position ? `${m.position}. ` : ""}{m.name}{m.userId === group.organizerId ? " (organizer)" : ""}</span>
            <span className="flex items-center gap-2">
              {current && (current.paid.includes(m.userId) ? <Badge tone="green">Paid</Badge> : <Badge tone="amber">Not yet</Badge>)}
              {isOrganizer && current && !current.paid.includes(m.userId) && <Button variant="secondary" className="text-xs" onClick={() => run(() => recordContribution(group.id, { userId: m.userId, method: "cash" }))}>Record cash</Button>}
            </span>
          </div>
        ))}
      </Card>

      {me && !me.bank && (
        <Card className="space-y-3">
          <h2 className="font-semibold">Where should your payout go?</h2>
          <Field label="Account number" id="acct" hint={suggestions.length ? `Looks like: ${suggestions.slice(0, 3).map((b) => b.name).join(", ")}` : "10 digits"}><Input id="acct" inputMode="numeric" maxLength={10} value={bank.accountNumber} onChange={(e) => setBank({ ...bank, accountNumber: e.target.value.replace(/\D/g, "") })} /></Field>
          <Field label="Bank" id="bankc"><Select id="bankc" value={bank.bankCode} onChange={(e) => setBank({ ...bank, bankCode: e.target.value })}><option value="">Choose your bank</option>{NIGERIAN_BANKS.map((b) => <option key={b.cbnCode} value={b.cbnCode}>{b.name}</option>)}</Select></Field>
          <Field label="Account name" id="acctname"><Input id="acctname" value={bank.accountName} onChange={(e) => setBank({ ...bank, accountName: e.target.value })} /></Field>
          <Button loading={busy} onClick={() => run(() => saveBank(group.id, bank))}>Save bank account</Button>
        </Card>
      )}

      <Card className="space-y-1 text-sm">
        <h2 className="font-semibold">Ledger</h2>
        <p className="flex justify-between"><span>Collected</span><Money minor={ledger.collectedMinor} /></p>
        <p className="flex justify-between"><span>Paid out</span><Money minor={ledger.paidOutMinor} /></p>
        <p className="flex justify-between font-semibold"><span>Held for this round</span><Money minor={ledger.heldMinor} /></p>
        {payouts.map((p) => <p key={p.round} className="text-slate-600">Round {p.round}: <Money minor={p.amountMinor} /> to {name(p.userId)} (ref {p.reference})</p>)}
      </Card>
    </div>
  );
}
