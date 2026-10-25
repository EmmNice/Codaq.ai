import { useEffect, useState } from "react";
import SignIn from "../components/SignIn.jsx";
import { Badge, Button, Card, Empty, ErrorNote, Money, Select, Spinner } from "../components/ui.jsx";
import { signOut } from "../lib/auth.js";
import { getMenu, kitchenBoard, kitchenMove, setAvailable } from "../lib/kitchen-api.js";
import { useUser } from "../lib/session.js";
import { FLOW, STATUS_LABEL } from "../../shared/delivery-rules.js";
import { formatPhone } from "../../shared/validation.js";

export default function Kitchen() {
  const user = useUser();
  const ok = user && ["kitchen", "admin"].includes(user.role);
  const [board, setBoard] = useState(null);
  const [menu, setMenu] = useState(null);
  const [rider, setRider] = useState({});
  const [error, setError] = useState(null);
  const load = () => Promise.all([kitchenBoard().then(setBoard), getMenu().then(setMenu)]).catch(setError);
  useEffect(() => {
    if (!ok) return undefined;
    void load();
    const t = setInterval(() => void load(), 20_000);
    return () => clearInterval(t);
  }, [ok]);
  if (!user) return <SignIn title="Kitchen sign-in" subtitle="Demo: 0800 000 0000, code 123456." />;
  if (!ok) return <Card className="space-y-2"><p>This page is for the kitchen.</p><Button variant="secondary" onClick={signOut}>Sign out</Button></Card>;
  const run = async (fn) => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between"><h1 className="text-2xl font-bold tracking-tight">Kitchen</h1><Button variant="ghost" onClick={signOut}>Sign out</Button></div>
      <ErrorNote error={error} />
      {!board ? <Spinner /> : board.orders.length === 0 ? <Empty title="No open orders">New orders appear here automatically.</Empty> : board.orders.map((o) => (
        <Card key={o.id} className="space-y-2">
          <div className="flex items-center justify-between"><p className="font-mono font-semibold">{o.code}</p><Badge tone={o.status === "received" ? "amber" : "blue"}>{STATUS_LABEL[o.status]}</Badge></div>
          <ul className="text-sm">{o.items.map((i) => <li key={i.itemId}>{i.quantity} × {i.name}</li>)}</ul>
          {o.note && <p className="text-sm font-medium text-amber-800">Note: {o.note}</p>}
          <p className="text-sm text-slate-600">{o.customer.name} · {formatPhone(o.customer.phone)} · {o.zone === "pickup" ? "pick-up" : `${o.customer.address ?? ""}${o.customer.landmark ? ` (${o.customer.landmark})` : ""}`} · <Money minor={o.totalMinor} /> {o.paymentMethod === "online" ? "paid" : "to collect"}</p>
          <div className="flex flex-wrap items-center gap-2">
            {(FLOW[o.status] ?? []).filter((s) => s !== "received" && !(s === "collected" && o.zone !== "pickup") && !(s === "out_for_delivery" && o.zone === "pickup")).map((s) =>
              s === "out_for_delivery" ? (
                <span key={s} className="flex gap-2">
                  <Select aria-label="Rider" value={rider[o.id] ?? ""} onChange={(e) => setRider({ ...rider, [o.id]: e.target.value })} className="w-40"><option value="">Choose rider</option>{board.riders.map((r) => <option key={r.id} value={r.id}>{r.name ?? formatPhone(r.phone)}</option>)}</Select>
                  <Button className="text-xs" disabled={!rider[o.id]} onClick={() => run(() => kitchenMove(o.id, { status: s, riderId: rider[o.id] }))}>Send out</Button>
                </span>
              ) : (
                <Button key={s} variant={s === "cancelled" ? "secondary" : "primary"} className="text-xs" onClick={() => run(() => kitchenMove(o.id, { status: s }))}>{s === "cancelled" ? "Cancel" : STATUS_LABEL[s]}</Button>
              ),
            )}
          </div>
        </Card>
      ))}
      {menu && (
        <Card className="space-y-2">
          <h2 className="font-semibold">Sold out today?</h2>
          {menu.items.map((m) => (
            <label key={m.id} className="flex min-h-11 items-center justify-between gap-3 text-sm">
              <span>{m.name}</span>
              <input type="checkbox" className="h-5 w-5" checked={m.available} onChange={(e) => run(() => setAvailable(m.id, e.target.checked))} aria-label={`${m.name} available`} />
            </label>
          ))}
        </Card>
      )}
    </div>
  );
}
