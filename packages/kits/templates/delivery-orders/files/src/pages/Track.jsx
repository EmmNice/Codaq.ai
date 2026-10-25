import { useEffect, useState } from "react";
import { Button, Card, ErrorNote, Field, Input, Money } from "../components/ui.jsx";
import { track } from "../lib/kitchen-api.js";
import { STATUS_LABEL } from "../../shared/delivery-rules.js";

export default function Track() {
  const [code, setCode] = useState("");
  const [phone, setPhone] = useState("");
  const [order, setOrder] = useState(null);
  const [error, setError] = useState(null);
  const find = async () => {
    setError(null);
    try {
      setOrder(await track(code, phone));
    } catch (e) {
      setOrder(null);
      setError(e);
    }
  };
  // Refresh every 30 s while the order is moving.
  useEffect(() => {
    if (!order || ["delivered", "collected", "cancelled"].includes(order.status)) return undefined;
    const t = setInterval(() => void track(code, phone).then(setOrder).catch(() => {}), 30_000);
    return () => clearInterval(t);
  }, [order, code, phone]);
  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">Track your order</h1>
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), find())}>
        <Field label="Order code" id="code"><Input id="code" placeholder="IB-7KX3Q" value={code} onChange={(e) => setCode(e.target.value)} required /></Field>
        <Field label="Phone number" id="tphone"><Input id="tphone" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} required /></Field>
        <Button type="submit" className="w-full">Find order</Button>
      </form>
      <ErrorNote error={error} />
      {order && (
        <Card className="space-y-2">
          <div className="flex justify-between"><p className="font-mono font-semibold">{order.code}</p><Money minor={order.totalMinor} className="font-semibold" /></div>
          <p className="text-lg font-semibold text-brand">{STATUS_LABEL[order.status]}</p>
          <ol className="space-y-1 text-sm text-slate-600">{order.timeline.map((t, i) => <li key={i}>{new Date(t.at).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })} · {STATUS_LABEL[t.status]}</li>)}</ol>
        </Card>
      )}
    </div>
  );
}
