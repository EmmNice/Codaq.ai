import { useEffect, useState } from "react";
import { Card, ErrorNote, Input, Money, Spinner } from "../components/ui.jsx";
import { PAYMENT_METHODS } from "../config.js";
import { report } from "../lib/pos-api.js";

const today = () => new Date(Date.now() + 3600_000).toISOString().slice(0, 10);

export default function Report() {
  const [date, setDate] = useState(today);
  const [r, setR] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    setR(null);
    report(date).then(setR, setError);
  }, [date]);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Sales</h1>
        <Input type="date" aria-label="Day" className="max-w-[11rem]" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      <ErrorNote error={error} />
      {!r ? <Spinner /> : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Card><p className="text-sm text-slate-500">Total</p><p className="text-xl font-bold"><Money minor={r.totalMinor} /></p></Card>
            <Card><p className="text-sm text-slate-500">Sales</p><p className="text-xl font-bold">{r.salesCount}</p></Card>
            {r.grossProfitMinor !== undefined && <Card><p className="text-sm text-slate-500">Gross profit</p><p className="text-xl font-bold"><Money minor={r.grossProfitMinor} /></p></Card>}
            <Card><p className="text-sm text-slate-500">Synced offline</p><p className="text-xl font-bold">{r.offlineSales}</p></Card>
          </div>
          <Card className="space-y-1">
            <h2 className="font-semibold">By payment</h2>
            {PAYMENT_METHODS.map((m) => <p key={m.id} className="flex justify-between text-sm"><span>{m.name}</span><Money minor={r.byMethod[m.id] ?? 0} /></p>)}
          </Card>
          <Card className="space-y-1">
            <h2 className="font-semibold">Low stock</h2>
            {r.lowStock.length === 0 ? <p className="text-sm text-slate-500">Everything is above its reorder level.</p> : r.lowStock.map((p) => <p key={p.id} className="flex justify-between text-sm"><span>{p.name}</span><span className="font-semibold text-amber-700">{p.stock} left</span></p>)}
          </Card>
          {r.shortStockSales > 0 && <p className="text-sm text-red-700">{r.shortStockSales} offline sale(s) sold more than the recorded stock. Count those products.</p>}
        </>
      )}
    </div>
  );
}
