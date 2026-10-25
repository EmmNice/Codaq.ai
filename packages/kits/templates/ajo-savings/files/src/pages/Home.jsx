import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, Money, Select, Spinner } from "../components/ui.jsx";
import { FREQUENCIES, MAX_MEMBERS } from "../config.js";
import { createGroup, joinGroup, myGroups } from "../lib/ajo-api.js";
import { parseAmount } from "../../shared/money.js";

const today = () => new Date(Date.now() + 3600_000).toISOString().slice(0, 10);

export default function Home({ user }) {
  const navigate = useNavigate();
  const [groups, setGroups] = useState(null);
  const [mode, setMode] = useState(null);
  const [form, setForm] = useState({ name: "", amount: "", frequency: "weekly", startDate: today(), membersMax: "10", displayName: user.name ?? "", inviteCode: "" });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => void myGroups().then(setGroups, setError), []);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setErrors({});
    try {
      const r =
        mode === "create"
          ? await createGroup({ name: form.name, contributionMinor: parseAmount(form.amount) ?? 0, frequency: form.frequency, startDate: form.startDate, membersMax: Number(form.membersMax), displayName: form.displayName })
          : await joinGroup({ inviteCode: form.inviteCode, displayName: form.displayName });
      navigate(`/groups/${r.group.id}`);
    } catch (err) {
      setError(err);
      if (err.details) setErrors(err.details);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-bold tracking-tight">My groups</h1>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setMode("join")}>Join</Button>
          <Button onClick={() => setMode("create")}>New group</Button>
        </div>
      </div>
      {mode && (
        <Card>
          <form className="space-y-4" onSubmit={submit} noValidate>
            <h2 className="font-semibold">{mode === "create" ? "Start a group" : "Join with an invite code"}</h2>
            {mode === "create" ? (
              <>
                <Field label="Group name" id="gname" error={errors.name}><Input id="gname" placeholder="Ogba market women" value={form.name} onChange={set("name")} /></Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Each person pays (₦)" id="gamount" error={errors.contributionMinor}><Input id="gamount" inputMode="decimal" placeholder="5,000" value={form.amount} onChange={set("amount")} /></Field>
                  <Field label="How often" id="gfreq" error={errors.frequency}><Select id="gfreq" value={form.frequency} onChange={set("frequency")}>{FREQUENCIES.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select></Field>
                  <Field label="First due date" id="gstart" error={errors.startDate}><Input id="gstart" type="date" value={form.startDate} onChange={set("startDate")} /></Field>
                  <Field label="Members" id="gmax" error={errors.membersMax} hint={`2 to ${MAX_MEMBERS}`}><Input id="gmax" inputMode="numeric" value={form.membersMax} onChange={set("membersMax")} /></Field>
                </div>
              </>
            ) : (
              <Field label="Invite code" id="gcode"><Input id="gcode" placeholder="8 letters from the organizer" value={form.inviteCode} onChange={set("inviteCode")} /></Field>
            )}
            <Field label="Your name (as members see it)" id="gdisplay" error={errors.displayName}><Input id="gdisplay" value={form.displayName} onChange={set("displayName")} /></Field>
            <ErrorNote error={error} />
            <div className="flex gap-2"><Button type="submit" loading={busy}>{mode === "create" ? "Create group" : "Join group"}</Button><Button variant="ghost" type="button" onClick={() => setMode(null)}>Cancel</Button></div>
          </form>
        </Card>
      )}
      {!groups ? <Spinner /> : groups.length === 0 ? <Empty title="No groups yet">Start a group or join one with an invite code.</Empty> : groups.map((g) => (
        <Link key={g.id} to={`/groups/${g.id}`} className="block">
          <Card className="flex items-center justify-between">
            <div><p className="font-semibold">{g.name}</p><p className="text-sm text-slate-600"><Money minor={g.contributionMinor} /> · {FREQUENCIES.find((f) => f.id === g.frequency)?.name.toLowerCase()}</p></div>
            <Badge tone={g.status === "active" ? "green" : g.status === "forming" ? "amber" : "slate"}>{g.status === "active" ? `Round ${g.currentRound}` : g.status === "forming" ? "Forming" : "Completed"}</Badge>
          </Card>
        </Link>
      ))}
    </div>
  );
}
