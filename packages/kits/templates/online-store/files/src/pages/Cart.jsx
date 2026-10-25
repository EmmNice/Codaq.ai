import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button, Card, Empty, ErrorNote, Field, Input, Money, Select } from "../components/ui.jsx";
import { DELIVERY_ZONES } from "../config.js";
import { cart, useCart } from "../lib/cart.js";
import { startCheckout } from "../lib/payments.js";
import { getProducts, placeOrder } from "../lib/store-api.js";
import { add, lineTotal } from "../../shared/money.js";
import { isValidPhone } from "../../shared/validation.js";

export default function Cart() {
  const items = useCart();
  const navigate = useNavigate();
  const [products, setProducts] = useState(new Map());
  const [form, setForm] = useState({ name: "", phone: "", email: "", address: "", zone: DELIVERY_ZONES[0].id, paymentMethod: "online" });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [placed, setPlaced] = useState(null);

  useEffect(() => {
    getProducts().then((list) => setProducts(new Map(list.map((p) => [p.id, p]))), setError);
  }, []);

  const lines = items.map((i) => ({ ...i, product: products.get(i.productId) })).filter((l) => l.product);
  const subtotal = lineTotal(lines.map((l) => ({ unitMinor: l.product.priceMinor, quantity: l.quantity })));
  const zone = DELIVERY_ZONES.find((z) => z.id === form.zone);
  const total = useMemo(() => add(subtotal, zone?.feeMinor ?? 0), [subtotal, zone]);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    const next = {};
    if (!form.name.trim()) next.name = "Enter your name.";
    if (!isValidPhone(form.phone)) next.phone = "Enter a valid phone number, e.g. 0803 123 4567.";
    if (form.zone !== "pickup" && !form.address.trim()) next.address = "Enter a delivery address.";
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    setError(null);
    try {
      const order = await placeOrder({
        items: items.map(({ productId, quantity }) => ({ productId, quantity })),
        customer: { name: form.name, phone: form.phone, email: form.email || undefined, address: form.address },
        zone: form.zone,
        paymentMethod: form.paymentMethod,
      });
      cart.clear();
      if (order.paymentMethod === "online") await startCheckout({ purpose: "order", purposeId: order.id, navigate });
      else setPlaced(order);
    } catch (err) {
      setError(err);
      if (err.details) setErrors(err.details);
    } finally {
      setBusy(false);
    }
  }

  if (placed)
    return (
      <Card className="mx-auto max-w-md space-y-3 text-center">
        <h1 className="text-xl font-bold">Order received</h1>
        <p className="text-slate-600">Your order code is <strong className="font-mono">{placed.code}</strong>. Pay <Money minor={placed.totalMinor} /> when it arrives.</p>
        <Button onClick={() => navigate("/track")}>Track your order</Button>
      </Card>
    );

  if (items.length === 0)
    return (
      <Empty title="Your cart is empty">
        <Link to="/" className="text-brand underline">Browse products</Link>
      </Empty>
    );

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
      <section className="min-w-0 space-y-3">
        <h1 className="text-2xl font-bold tracking-tight">Your cart</h1>
        {lines.map((l) => (
          <Card key={l.productId} className="flex min-w-0 items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate font-medium">{l.product.name}</p>
              <p className="text-sm text-slate-600"><Money minor={l.product.priceMinor} /> each</p>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" className="w-11 px-0" aria-label={`Remove one ${l.product.name}`} onClick={() => cart.set(l.productId, l.quantity - 1)}>−</Button>
              <span className="w-6 text-center tabular-nums" aria-live="polite">{l.quantity}</span>
              <Button variant="secondary" className="w-11 px-0" aria-label={`Add one ${l.product.name}`} disabled={l.quantity >= l.product.stock} onClick={() => cart.set(l.productId, l.quantity + 1)}>+</Button>
            </div>
          </Card>
        ))}
      </section>

      <Card className="h-fit space-y-4">
        <h2 className="text-lg font-semibold">Delivery and payment</h2>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field label="Full name" id="name" error={errors.name}><Input id="name" autoComplete="name" value={form.name} onChange={set("name")} /></Field>
          <Field label="Phone number" id="phone" error={errors.phone} hint="We'll send order updates on WhatsApp or SMS."><Input id="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" value={form.phone} onChange={set("phone")} /></Field>
          <Field label="Email (optional)" id="email" error={errors.email}><Input id="email" type="email" autoComplete="email" value={form.email} onChange={set("email")} /></Field>
          <Field label="Delivery area" id="zone">
            <Select id="zone" value={form.zone} onChange={set("zone")}>
              {DELIVERY_ZONES.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </Select>
          </Field>
          {form.zone !== "pickup" && <Field label="Address" id="address" error={errors.address}><Input id="address" autoComplete="street-address" value={form.address} onChange={set("address")} /></Field>}
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-slate-800">Payment</legend>
            {[["online", "Pay now (card, transfer, USSD)"], ["pay_on_delivery", "Pay on delivery"]].map(([v, label]) => (
              <label key={v} className="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 px-3">
                <input type="radio" name="pay" value={v} checked={form.paymentMethod === v} onChange={set("paymentMethod")} /> {label}
              </label>
            ))}
          </fieldset>
          <dl className="space-y-1 border-t border-slate-200 pt-3 text-sm">
            <div className="flex justify-between"><dt>Subtotal</dt><dd><Money minor={subtotal} /></dd></div>
            <div className="flex justify-between"><dt>Delivery</dt><dd><Money minor={zone?.feeMinor ?? 0} /></dd></div>
            <div className="flex justify-between text-base font-bold"><dt>Total</dt><dd><Money minor={total} /></dd></div>
          </dl>
          <ErrorNote error={error} />
          <Button type="submit" className="w-full" loading={busy}>{form.paymentMethod === "online" ? "Continue to payment" : "Place order"}</Button>
        </form>
      </Card>
    </div>
  );
}
