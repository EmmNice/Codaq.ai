import { useEffect, useState } from "react";
import SignIn from "../components/SignIn.jsx";
import { Badge, Button, Card, Empty, ErrorNote, Money, Spinner } from "../components/ui.jsx";
import { signOut } from "../lib/auth.js";
import { useUser } from "../lib/session.js";
import { adminOrders, moveOrder } from "../lib/store-api.js";
import { FLOW, STATUS_LABEL } from "../../shared/store-rules.js";
import { formatPhone } from "../../shared/validation.js";

const TONE = { awaiting_payment: "amber", pending: "blue", paid: "green", preparing: "blue", out_for_delivery: "blue", delivered: "slate", cancelled: "red" };

export default function Admin() {
  const user = useUser();
  const [orders, setOrders] = useState(null);
  const [error, setError] = useState(null);
  const [busyId, setBusyId] = useState(null);

  const load = () => adminOrders().then(setOrders, setError);
  useEffect(() => {
    if (user?.role === "admin") void load();
  }, [user]);

  if (!user) return <SignIn title="Owner sign-in" subtitle="Sign in with the owner's phone number. In demo mode use 0800 000 0000." />;
  if (user.role !== "admin")
    return (
      <Card className="mx-auto max-w-md space-y-3">
        <p>This page is for the shop owner.</p>
        <Button variant="secondary" onClick={signOut}>Sign out</Button>
      </Card>
    );

  async function move(order, status) {
    setBusyId(order.id);
    setError(null);
    try {
      await moveOrder(order.id, status);
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Orders</h1>
        <Button variant="ghost" onClick={signOut}>Sign out</Button>
      </div>
      <ErrorNote error={error} />
      {!orders ? (
        <div className="flex justify-center py-10"><Spinner /></div>
      ) : orders.length === 0 ? (
        <Empty title="No orders yet">New orders appear here.</Empty>
      ) : (
        <div className="space-y-3">
          {orders.map((o) => (
            <Card key={o.id} className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-mono font-semibold">{o.code}</p>
                <Badge tone={TONE[o.status]}>{STATUS_LABEL[o.status]}</Badge>
              </div>
              <p className="text-sm text-slate-700">{o.customer.name} · {formatPhone(o.customer.phone)} · <Money minor={o.totalMinor} /> · {o.paymentMethod === "online" ? "online" : "pay on delivery"}</p>
              {o.customer.address && <p className="text-sm text-slate-500">{o.customer.address}</p>}
              <div className="flex flex-wrap gap-2">
                {(FLOW[o.status] ?? []).filter((s) => s !== "paid").map((s) => (
                  <Button key={s} variant={s === "cancelled" ? "secondary" : "primary"} className="text-xs" loading={busyId === o.id} onClick={() => move(o, s)}>
                    {s === "cancelled" ? "Cancel" : `Mark ${STATUS_LABEL[s].toLowerCase()}`}
                  </Button>
                ))}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
