import { useEffect, useState } from "react";
import { Button, Card, ErrorNote, Field, Input, Money, Select, Spinner } from "../components/ui.jsx";
import { adjustStock, adminProducts, saveProduct } from "../lib/pos-api.js";
import { MOVEMENT_REASONS } from "../../shared/pos-rules.js";
import { parseAmount } from "../../shared/money.js";

export default function Stock() {
  const [products, setProducts] = useState(null);
  const [error, setError] = useState(null);
  const [adjusting, setAdjusting] = useState(null);
  const [delta, setDelta] = useState("");
  const [reason, setReason] = useState("restock");
  const [form, setForm] = useState({ name: "", sku: "", price: "", cost: "" });
  const load = () => adminProducts().then(setProducts, setError);
  useEffect(() => void load(), []);

  const run = async (fn) => {
    setError(null);
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      setError(e);
      return false;
    }
  };

  if (!products) return <Spinner />;
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">Stock</h1>
      <ErrorNote error={error} />
      <div className="space-y-2">
        {products.map((p) => (
          <Card key={p.id} className="space-y-2 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0"><p className="truncate font-medium">{p.name}</p><p className="text-xs text-slate-500">{p.sku} · <Money minor={p.priceMinor} /> (cost <Money minor={p.costMinor} />)</p></div>
              <p className={`text-lg font-bold tabular-nums ${p.stock <= p.reorderLevel ? "text-amber-700" : ""}`}>{p.stock}</p>
            </div>
            {adjusting === p.id ? (
              <div className="flex flex-wrap items-end gap-2">
                <Input aria-label="Change in stock" inputMode="numeric" placeholder="+24 or -2" className="w-28" value={delta} onChange={(e) => setDelta(e.target.value)} />
                <Select aria-label="Reason" className="w-48" value={reason} onChange={(e) => setReason(e.target.value)}>{Object.entries(MOVEMENT_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
                <Button onClick={async () => (await run(() => adjustStock(p.id, { delta: Number(delta), reason }))) && (setAdjusting(null), setDelta(""))}>Save</Button>
                <Button variant="ghost" onClick={() => setAdjusting(null)}>Cancel</Button>
              </div>
            ) : (
              <Button variant="secondary" className="text-xs" onClick={() => setAdjusting(p.id)}>Restock or adjust</Button>
            )}
          </Card>
        ))}
      </div>
      <Card className="space-y-3">
        <h2 className="font-semibold">Add a product</h2>
        <Field label="Name" id="pname"><Input id="pname" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="SKU / barcode" id="psku"><Input id="psku" value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Price (₦)" id="pprice"><Input id="pprice" inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} /></Field>
          <Field label="Cost (₦)" id="pcost"><Input id="pcost" inputMode="decimal" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} /></Field>
        </div>
        <Button onClick={async () => (await run(() => saveProduct({ name: form.name, sku: form.sku, priceMinor: parseAmount(form.price), costMinor: parseAmount(form.cost || "0") }))) && setForm({ name: "", sku: "", price: "", cost: "" })}>Add product</Button>
      </Card>
    </div>
  );
}
