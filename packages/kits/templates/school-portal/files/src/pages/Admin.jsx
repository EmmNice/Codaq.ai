import { useEffect, useState } from "react";
import { Button, Card, ErrorNote, Field, Input, Money, Select, Spinner } from "../components/ui.jsx";
import { CURRENT_TERM, TERMS } from "../config.js";
import { FEES } from "../data/school.js";
import { announce, feeReminders, lookups, outstanding, publish, raiseInvoices } from "../lib/school-api.js";

export default function Admin() {
  const [meta, setMeta] = useState(null);
  const [owing, setOwing] = useState(null);
  const [classId, setClassId] = useState("");
  const [note, setNote] = useState(null);
  const [error, setError] = useState(null);
  const [msg, setMsg] = useState({ title: "", body: "" });
  const load = () => outstanding(CURRENT_TERM).then(setOwing, setError);
  useEffect(() => {
    lookups().then((m) => (setMeta(m), setClassId(m.classes[0]?.id ?? "")), setError);
    void load();
  }, []);
  const run = async (fn, done) => {
    setError(null);
    setNote(null);
    try {
      const r = await fn();
      setNote(done(r));
      await load();
    } catch (e) {
      setError(e);
    }
  };
  if (!meta) return <Spinner />;
  const total = (owing ?? []).reduce((s, i) => s + i.balanceMinor, 0);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">School office · {TERMS[CURRENT_TERM]}</h1>
      <ErrorNote error={error} />
      {note && <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status">{note}</p>}
      <Card className="space-y-3">
        <Select aria-label="Class" value={classId} onChange={(e) => setClassId(e.target.value)}>{meta.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => run(() => publish(classId, CURRENT_TERM), () => "Results published. Parents have been texted.")}>Publish results</Button>
          <Button variant="secondary" onClick={() => run(() => raiseInvoices({ classId, term: CURRENT_TERM, description: "School fees", amountMinor: FEES[classId] }), (r) => `${r.created} invoice(s) raised, ${r.skipped} already had one.`)}>
            Raise fees (<Money minor={FEES[classId] ?? 0} />)
          </Button>
        </div>
      </Card>
      <Card className="space-y-2">
        <div className="flex items-center justify-between"><h2 className="font-semibold">Outstanding fees</h2><Money minor={total} className="font-semibold" /></div>
        {!owing ? <Spinner /> : owing.length === 0 ? <p className="text-sm text-slate-500">Nothing outstanding.</p> : owing.map((i) => <p key={i.id} className="flex justify-between text-sm"><span>{i.student} ({i.classId})</span><Money minor={i.balanceMinor} /></p>)}
        {owing?.length > 0 && <Button variant="secondary" onClick={() => run(() => feeReminders(CURRENT_TERM), (r) => `${r.sent} reminder(s) sent.`)}>Text fee reminders</Button>}
      </Card>
      <Card className="space-y-3">
        <h2 className="font-semibold">Announcement to all parents</h2>
        <Field label="Title" id="atitle"><Input id="atitle" value={msg.title} onChange={(e) => setMsg({ ...msg, title: e.target.value })} /></Field>
        <Field label="Message" id="abody"><textarea id="abody" rows={3} className="block w-full rounded-xl border border-slate-300 px-3 py-2" value={msg.body} onChange={(e) => setMsg({ ...msg, body: e.target.value })} /></Field>
        <Button onClick={() => run(() => announce(msg), () => (setMsg({ title: "", body: "" }), "Announcement posted."))}>Post</Button>
      </Card>
    </div>
  );
}
