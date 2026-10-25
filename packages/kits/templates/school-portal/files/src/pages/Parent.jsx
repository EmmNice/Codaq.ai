import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Badge, Button, Card, Empty, ErrorNote, Money, Spinner } from "../components/ui.jsx";
import { TERMS } from "../config.js";
import { startCheckout } from "../lib/payments.js";
import { parentDashboard } from "../lib/school-api.js";

export default function Parent() {
  const navigate = useNavigate();
  const [d, setD] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  useEffect(() => void parentDashboard().then(setD, setError), []);
  if (error) return <ErrorNote error={error} />;
  if (!d) return <Spinner />;
  const pay = async (invoiceId) => {
    setBusy(invoiceId);
    try {
      await startCheckout({ purpose: "fees", purposeId: invoiceId, navigate });
    } catch (e) {
      setError(e);
      setBusy(null);
    }
  };
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold tracking-tight">My children</h1>
      {d.children.map((c) => (
        <Card key={c.id} className="space-y-4">
          <div><p className="text-lg font-semibold">{c.name}</p><p className="text-sm text-slate-600">{c.className} · {c.admissionNo}</p></div>
          <div className="space-y-2">
            <h2 className="font-semibold">Fees</h2>
            {c.invoices.length === 0 ? <p className="text-sm text-slate-500">No fees due.</p> : c.invoices.map((i) => (
              <div key={i.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>{i.description}, {TERMS[i.term] ?? i.term}</span>
                {i.balanceMinor > 0 ? (
                  <span className="flex items-center gap-2"><span>Balance <Money minor={i.balanceMinor} className="font-semibold" /></span><Button className="text-xs" loading={busy === i.id} onClick={() => pay(i.id)}>Pay now</Button></span>
                ) : <Badge tone="green">Paid</Badge>}
              </div>
            ))}
          </div>
          <div className="space-y-2">
            <h2 className="font-semibold">{TERMS[d.term]} results</h2>
            {!c.results ? <p className="text-sm text-slate-500">Results will appear here when the school publishes them.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-slate-500"><th className="py-1 pr-2">Subject</th><th className="pr-2">CA</th><th className="pr-2">Exam</th><th className="pr-2">Total</th><th>Grade</th></tr></thead>
                  <tbody>{c.results.lines.map((l) => <tr key={l.subjectId} className="border-t border-slate-100"><td className="py-1.5 pr-2">{l.subject}</td><td className="pr-2 tabular-nums">{l.ca ?? "–"}</td><td className="pr-2 tabular-nums">{l.exam ?? "–"}</td><td className="pr-2 font-semibold tabular-nums">{l.total ?? "–"}</td><td>{l.grade ?? "–"}</td></tr>)}</tbody>
                </table>
                {c.results.average !== null && <p className="mt-2 text-sm">Average: <strong>{c.results.average}</strong></p>}
              </div>
            )}
          </div>
        </Card>
      ))}
      <section className="space-y-2">
        <h2 className="font-semibold">Announcements</h2>
        {d.announcements.length === 0 ? <Empty title="No announcements" /> : d.announcements.map((a) => <Card key={a.id}><p className="font-medium">{a.title}</p><p className="mt-1 whitespace-pre-line text-sm text-slate-600">{a.body}</p></Card>)}
      </section>
    </div>
  );
}
