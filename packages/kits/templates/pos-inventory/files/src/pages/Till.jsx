import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Card, ErrorNote, Field, Input, Money, Spinner } from "../components/ui.jsx";
import { PAYMENT_METHODS } from "../config.js";
import { productsWithCache, sell } from "../lib/pos-api.js";
import { lineTotal, parseAmount, subtract } from "../../shared/money.js";

export default function Till() {
  const [products, setProducts] = useState(null);
  const [cached, setCached] = useState(false);
  const [search, setSearch] = useState("");
  const [cart, setCart] = useState([]);
  const [method, setMethod] = useState("cash");
  const [cash, setCash] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);

  const load = () => productsWithCache().then((r) => (setProducts(r.products), setCached(r.cached)), setError);
  useEffect(() => void load(), []);

  const byId = useMemo(() => new Map((products ?? []).map((p) => [p.id, p])), [products]);
  const q = search.trim().toLowerCase();
  const matches = (products ?? []).filter((p) => !q || p.name.toLowerCase().includes(q) || p.sku.includes(q)).slice(0, 30);
  const lines = cart.map((c) => ({ ...c, product: byId.get(c.productId) })).filter((l) => l.product);
  const total = lineTotal(lines.map((l) => ({ unitMinor: l.product.priceMinor, quantity: l.quantity })));
  const received = parseAmount(cash);
  const change = method === "cash" && received !== null && received >= total ? subtract(received, total) : null;

  const add = (id) => setCart((c) => (c.some((x) => x.productId === id) ? c.map((x) => (x.productId === id ? { ...x, quantity: x.quantity + 1 } : x)) : [...c, { productId: id, quantity: 1 }]));
  const setQty = (id, quantity) => setCart((c) => c.map((x) => (x.productId === id ? { ...x, quantity } : x)).filter((x) => x.quantity > 0));

  async function complete() {
    setBusy(true);
    setError(null);
    try {
      const r = await sell({ lines: cart, paymentMethod: method, cashReceivedMinor: method === "cash" ? received ?? undefined : undefined, customerPhone: phone || undefined });
      setDone({ ...r, totalMinor: total, changeMinor: change ?? 0 });
      setCart([]);
      setCash("");
      setPhone("");
      void load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  if (!products) return error ? <><ErrorNote error={error} /><Button className="mt-3" variant="secondary" onClick={load}>Try again</Button></> : <Spinner />;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
      <section className="space-y-3">
        {cached && <p className="text-sm text-amber-700">Offline: showing saved prices and stock.</p>}
        <Input type="search" placeholder="Search name or scan/type SKU" aria-label="Search products" value={search} onChange={(e) => setSearch(e.target.value)} autoFocus />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {matches.map((p) => (
            <button key={p.id} onClick={() => add(p.id)} disabled={p.stock <= 0} className="min-h-16 rounded-xl bg-white p-3 text-left ring-1 ring-slate-200 disabled:opacity-50">
              <span className="block text-sm font-medium leading-snug">{p.name}</span>
              <span className="mt-1 flex items-center justify-between text-sm"><Money minor={p.priceMinor} className="font-semibold" />{p.stock <= p.reorderLevel ? <Badge tone={p.stock <= 0 ? "red" : "amber"}>{p.stock} left</Badge> : <span className="text-slate-500">{p.stock}</span>}</span>
            </button>
          ))}
        </div>
      </section>

      <Card className="h-fit space-y-3">
        <h2 className="text-lg font-semibold">Current sale</h2>
        {done && (
          <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status">
            Sale {done.queued ? "saved on this device" : done.sale.number} · <Money minor={done.totalMinor} />{done.changeMinor ? <> · change <Money minor={done.changeMinor} /></> : null}
          </p>
        )}
        {lines.length === 0 ? <p className="text-sm text-slate-500">Tap products to add them.</p> : lines.map((l) => (
          <div key={l.productId} className="flex items-center justify-between gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{l.product.name}</span>
            <Button variant="secondary" className="w-11 px-0" aria-label={`One less ${l.product.name}`} onClick={() => setQty(l.productId, l.quantity - 1)}>−</Button>
            <span className="w-6 text-center tabular-nums">{l.quantity}</span>
            <Button variant="secondary" className="w-11 px-0" aria-label={`One more ${l.product.name}`} onClick={() => setQty(l.productId, l.quantity + 1)}>+</Button>
          </div>
        ))}
        <p className="flex justify-between border-t border-slate-200 pt-2 text-lg font-bold"><span>Total</span><Money minor={total} /></p>
        <div className="grid grid-cols-3 gap-2">
          {PAYMENT_METHODS.map((m) => (
            <button key={m.id} onClick={() => setMethod(m.id)} aria-pressed={method === m.id} className={`min-h-11 rounded-xl px-2 text-xs font-semibold ${method === m.id ? "bg-brand text-on-brand" : "bg-white ring-1 ring-slate-200"}`}>{m.name}</button>
          ))}
        </div>
        {method === "cash" && (
          <Field label="Cash received" id="cash" hint={change !== null ? undefined : "Enter the amount handed over."}>
            <Input id="cash" inputMode="decimal" placeholder="₦" value={cash} onChange={(e) => setCash(e.target.value)} />
          </Field>
        )}
        {change !== null && <p className="text-base">Change: <Money minor={change} className="font-bold" /></p>}
        <Field label="Customer phone for SMS receipt (optional)" id="rphone"><Input id="rphone" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <ErrorNote error={error} />
        <Button className="w-full" loading={busy} disabled={!lines.length || (method === "cash" && change === null)} onClick={complete}>Complete sale</Button>
      </Card>
    </div>
  );
}
