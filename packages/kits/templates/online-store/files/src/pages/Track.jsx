import { useState } from "react";
import { Button, Card, ErrorNote, Field, Input, Money } from "../components/ui.jsx";
import { trackOrder } from "../lib/store-api.js";
import { STATUS_LABEL } from "../../shared/store-rules.js";

const STEPS = ["paid", "preparing", "out_for_delivery", "delivered"];

export default function Track() {
  const [code, setCode] = useState("");
  const [phone, setPhone] = useState("");
  const [order, setOrder] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setOrder(await trackOrder(code, phone));
    } catch (err) {
      setOrder(null);
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const reached = order ? Math.max(STEPS.indexOf(order.status), order.status === "pending" ? 0 : -1) : -1;
  return (
    <div className="mx-auto max-w-md space-y-5">
      <h1 className="text-2xl font-bold tracking-tight">Track your order</h1>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Order code" id="code"><Input id="code" placeholder="LP-7KX3Q2" value={code} onChange={(e) => setCode(e.target.value)} required /></Field>
        <Field label="Phone number used for the order" id="phone"><Input id="phone" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} required /></Field>
        <ErrorNote error={error} />
        <Button type="submit" className="w-full" loading={busy}>Find order</Button>
      </form>
      {order && (
        <Card className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="font-mono font-semibold">{order.code}</p>
            <p className="font-semibold"><Money minor={order.totalMinor} /></p>
          </div>
          <p className="text-sm text-slate-600">Status: <strong>{STATUS_LABEL[order.status]}</strong></p>
          {order.status !== "cancelled" && (
            <ol className="grid grid-cols-4 gap-1 text-center text-xs">
              {STEPS.map((s, i) => (
                <li key={s} className={`rounded-lg px-1 py-2 ${i <= reached ? "bg-brand text-on-brand" : "bg-slate-100 text-slate-500"}`}>{STATUS_LABEL[s]}</li>
              ))}
            </ol>
          )}
        </Card>
      )}
    </div>
  );
}
