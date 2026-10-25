// Payment return page (asks the server for the verified result) and the demo checkout page.
// Routes: <Route path="/payment/return" element={<PaymentReturn />} />
//         <Route path="/demo-checkout/:reference" element={<DemoCheckout />} />
// Codaq module: payments.
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { api } from "../lib/api.js";
import { returnedReference, waitForPayment } from "../lib/payments.js";
import { Button, Card, ErrorNote, Money, Spinner } from "./ui.jsx";

export function PaymentReturn({ successLink = "/", successLabel = "Continue" }) {
  const [payment, setPayment] = useState(null);
  const [error, setError] = useState(null);
  const location = useLocation();
  useEffect(() => {
    const reference = returnedReference(location.search);
    if (!reference) {
      setError(new Error("We couldn't find your payment reference."));
      return;
    }
    waitForPayment(reference).then(setPayment, setError);
  }, [location.search]);

  if (error) return <Card className="mx-auto mt-10 max-w-md space-y-3"><ErrorNote error={error} /><Link className="text-brand underline" to="/">Back home</Link></Card>;
  if (!payment || payment.status === "pending")
    return (
      <Card className="mx-auto mt-10 flex max-w-md items-center gap-3">
        <Spinner /> <p className="text-slate-700">Confirming your payment with the bank…</p>
      </Card>
    );
  const ok = payment.status === "success";
  return (
    <Card className="mx-auto mt-10 max-w-md space-y-3 text-center">
      <p className={`text-4xl ${ok ? "text-emerald-600" : "text-amber-600"}`} aria-hidden="true">{ok ? "✓" : "!"}</p>
      <h1 className="text-xl font-bold">{ok ? "Payment received" : "Payment not completed"}</h1>
      <p className="text-slate-600">
        <Money minor={payment.amountMinor} currency={payment.currency} /> · ref <span className="font-mono text-xs">{payment.reference}</span>
      </p>
      <Link to={ok ? successLink : "/"} className="inline-block">
        <Button>{ok ? successLabel : "Back"}</Button>
      </Link>
    </Card>
  );
}

export function DemoCheckout() {
  const { reference } = useParams();
  const navigate = useNavigate();
  const [payment, setPayment] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api(`/api/payments/${reference}`).then(setPayment, () => setPayment(null));
  }, [reference]);
  const finish = async (outcome) => {
    setBusy(true);
    await api(`/api/payments/demo/${reference}`, { method: "POST", body: { outcome } });
    navigate(`/payment/return?reference=${reference}`, { replace: true });
  };
  if (!payment) return <Card className="mx-auto mt-10 max-w-md"><Spinner /></Card>;
  return (
    <Card className="mx-auto mt-10 max-w-md space-y-4">
      <p className="rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-900">Demo checkout: no real money moves. With Bachs connected, customers pay on its secure page (card, bank transfer or mobile money).</p>
      <div>
        <p className="text-sm text-slate-500">{payment.description || "Payment"}</p>
        <p className="text-3xl font-bold"><Money minor={payment.amountMinor} currency={payment.currency} /></p>
      </div>
      <Button className="w-full" loading={busy} onClick={() => finish("success")}>Pay now (demo)</Button>
      <Button variant="secondary" className="w-full" disabled={busy} onClick={() => finish("cancel")}>Cancel</Button>
    </Card>
  );
}
