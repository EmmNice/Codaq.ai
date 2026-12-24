import { useEffect, useState } from "react";
import SignIn from "../components/SignIn.jsx";
import { Button, Card, Empty, ErrorNote, Input, Money, Spinner } from "../components/ui.jsx";
import { signOut } from "../lib/auth.js";
import { delivered, myDeliveries } from "../lib/kitchen-api.js";
import { useUser } from "../lib/session.js";
import { formatPhone } from "../../shared/validation.js";

export default function Rider() {
  const user = useUser();
  const [orders, setOrders] = useState(null);
  const [codes, setCodes] = useState({});
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  const load = () => myDeliveries().then(setOrders, setError);
  useEffect(() => {
    if (user?.role === "rider") void load();
  }, [user]);
  if (!user) return <SignIn title="Rider sign-in" subtitle="Demo: 0802 222 2222, code 123456." />;
  if (user.role !== "rider") return <Card className="space-y-2"><p>This page is for riders.</p><Button variant="secondary" onClick={signOut}>Sign out</Button></Card>;
  const confirm = async (o) => {
    setError(null);
    try {
      await delivered(o.id, codes[o.id] ?? "");
      setDone(o.code);
      await load();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between"><h1 className="text-2xl font-bold tracking-tight">My deliveries</h1><Button variant="ghost" onClick={signOut}>Sign out</Button></div>
      <ErrorNote error={error} />
      {done && <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status">{done} delivered.</p>}
      {!orders ? <Spinner /> : orders.length === 0 ? <Empty title="No deliveries right now" /> : orders.map((o) => (
        <Card key={o.id} className="space-y-2">
          <p className="font-mono font-semibold">{o.code}</p>
          <p className="text-sm">{o.customer.address}{o.customer.landmark ? ` (${o.customer.landmark})` : ""}</p>
          <p className="text-sm"><a className="underline" href={`tel:${o.customer.phone}`}>{o.customer.name}, {formatPhone(o.customer.phone)}</a></p>
          {o.paymentMethod !== "online" && <p className="text-sm font-semibold text-amber-800">Collect <Money minor={o.totalMinor} /></p>}
          <div className="flex gap-2">
            <Input aria-label="Customer's delivery code" inputMode="numeric" maxLength={4} placeholder="4-digit code" value={codes[o.id] ?? ""} onChange={(e) => setCodes({ ...codes, [o.id]: e.target.value.replace(/\D/g, "") })} className="w-36" />
            <Button disabled={(codes[o.id] ?? "").length !== 4} onClick={() => confirm(o)}>Delivered</Button>
          </div>
        </Card>
      ))}
    </div>
  );
}
