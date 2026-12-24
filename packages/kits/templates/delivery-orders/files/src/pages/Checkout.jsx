import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button, Card, Empty, ErrorNote, Field, Input, Money, Select } from "../components/ui.jsx";
import { DELIVERY_ZONES, MIN_ORDER_MINOR } from "../config.js";
import { basket, useBasket } from "../lib/basket.js";
import { getMenu, placeOrder } from "../lib/kitchen-api.js";
import { startCheckout } from "../lib/payments.js";
import { add, lineTotal } from "../../shared/money.js";
import { isValidPhone } from "../../shared/validation.js";

export default function Checkout() {
  const items = useBasket();
  const navigate = useNavigate();
  const [menu, setMenu] = useState(null);
  const [form, setForm] = useState({ name: "", phone: "", address: "", landmark: "", zone: DELIVERY_ZONES[0].id, note: "", paymentMethod: "online" });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [placed, setPlaced] = useState(null);
  useEffect(() => void getMenu().then(setMenu, setError), []);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  if (placed)
    return (
      <Card className="space-y-2 text-center">
        <h1 className="text-xl font-bold">Order received</h1>
        <p>Order <strong className="font-mono">{placed.order.code}</strong>. Pay <Money minor={placed.order.totalMinor} /> when it arrives.</p>
        <p className="text-sm text-slate-600">We've texted you a 4-digit delivery code. Give it to the rider when you have your food.{placed.demoDeliveryCode ? ` (Demo code: ${placed.demoDeliveryCode})` : ""}</p>
        <Link to="/track" className="text-brand underline">Track your order</Link>
      </Card>
    );
  if (!items.length) return <Empty title="Your basket is empty"><Link to="/" className="text-brand underline">See the menu</Link></Empty>;
  if (!menu) return error ? <ErrorNote error={error} /> : null;

  const lines = items.map((i) => ({ ...i, item: menu.items.find((m) => m.id === i.itemId) })).filter((l) => l.item);
  const subtotal = lineTotal(lines.map((l) => ({ unitMinor: l.item.priceMinor, quantity: l.quantity })));
  const zone = DELIVERY_ZONES.find((z) => z.id === form.zone);

  async function submit(e) {
    e.preventDefault();
    const next = {};
    if (!form.name.trim()) next.name = "Enter your name.";
    if (!isValidPhone(form.phone)) next.phone = "Enter a valid phone number.";
    if (form.zone !== "pickup" && !form.address.trim()) next.address = "Enter the delivery address.";
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    setError(null);
    try {
      const r = await placeOrder({ items: items.map(({ itemId, quantity }) => ({ itemId, quantity })), customer: { name: form.name, phone: form.phone, address: form.address, landmark: form.landmark }, zone: form.zone, note: form.note, paymentMethod: form.paymentMethod });
      basket.clear();
      if (r.order.paymentMethod === "online") await startCheckout({ purpose: "order", purposeId: r.order.id, navigate });
      else setPlaced(r);
    } catch (err) {
      setError(err);
      if (err.details) setErrors(err.details);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <h1 className="text-2xl font-bold tracking-tight">Checkout</h1>
      <Card className="space-y-1 text-sm">
        {lines.map((l) => <p key={l.itemId} className="flex justify-between"><span>{l.quantity} × {l.item.name}</span><Money minor={l.item.priceMinor * l.quantity} /></p>)}
      </Card>
      <Field label="Your name" id="name" error={errors.name}><Input id="name" autoComplete="name" value={form.name} onChange={set("name")} /></Field>
      <Field label="Phone number" id="phone" error={errors.phone} hint="Order updates come on WhatsApp or SMS."><Input id="phone" type="tel" inputMode="tel" autoComplete="tel" value={form.phone} onChange={set("phone")} /></Field>
      <Field label="Area" id="zone"><Select id="zone" value={form.zone} onChange={set("zone")}>{DELIVERY_ZONES.map((z) => <option key={z.id} value={z.id}>{z.name} (about {z.minutes} min)</option>)}</Select></Field>
      {form.zone !== "pickup" && (
        <>
          <Field label="Address" id="address" error={errors.address}><Input id="address" autoComplete="street-address" value={form.address} onChange={set("address")} /></Field>
          <Field label="Landmark (helps the rider)" id="landmark"><Input id="landmark" placeholder="Opposite the filling station" value={form.landmark} onChange={set("landmark")} /></Field>
        </>
      )}
      <Field label="Note for the kitchen (optional)" id="note"><Input id="note" placeholder="Less pepper, please" value={form.note} onChange={set("note")} /></Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Payment</legend>
        {[["online", "Pay now (card, transfer, USSD)"], ["pay_on_delivery", "Pay on delivery (cash or transfer)"]].map(([v, label]) => (
          <label key={v} className="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 px-3"><input type="radio" name="pay" value={v} checked={form.paymentMethod === v} onChange={set("paymentMethod")} /> {label}</label>
        ))}
      </fieldset>
      <dl className="space-y-1 text-sm">
        <div className="flex justify-between"><dt>Food</dt><dd><Money minor={subtotal} /></dd></div>
        <div className="flex justify-between"><dt>Delivery</dt><dd><Money minor={zone.feeMinor} /></dd></div>
        <div className="flex justify-between text-base font-bold"><dt>Total</dt><dd><Money minor={add(subtotal, zone.feeMinor)} /></dd></div>
      </dl>
      {subtotal < MIN_ORDER_MINOR && <p className="text-sm text-amber-700">Minimum order is <Money minor={MIN_ORDER_MINOR} />.</p>}
      <ErrorNote error={error} />
      <Button type="submit" className="w-full" loading={busy} disabled={subtotal < MIN_ORDER_MINOR}>{form.paymentMethod === "online" ? "Continue to payment" : "Place order"}</Button>
    </form>
  );
}
