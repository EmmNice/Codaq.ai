import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Button, Card, ErrorNote, Money, Spinner } from "../components/ui.jsx";
import { OPENING_HOURS } from "../config.js";
import { CATEGORIES } from "../data/menu.js";
import { basket, useBasket } from "../lib/basket.js";
import { getMenu } from "../lib/kitchen-api.js";
import { lineTotal } from "../../shared/money.js";

export default function Menu() {
  const [menu, setMenu] = useState(null);
  const [error, setError] = useState(null);
  const items = useBasket();
  const load = () => getMenu().then(setMenu, setError);
  useEffect(() => void load(), []);
  if (error) return <div className="space-y-3"><ErrorNote error={error} /><Button variant="secondary" onClick={load}>Try again</Button></div>;
  if (!menu) return <Spinner />;
  const qty = (id) => items.find((i) => i.itemId === id)?.quantity ?? 0;
  const total = lineTotal(items.map((i) => ({ unitMinor: menu.items.find((m) => m.id === i.itemId)?.priceMinor ?? 0, quantity: i.quantity })));
  const today = OPENING_HOURS[new Date(Date.now() + 3600_000).getUTCDay()];
  return (
    <div className="space-y-6 pb-20">
      <section className="rounded-3xl bg-brand px-5 py-8 text-on-brand">
        <h1 className="text-3xl font-bold tracking-tight">Home-style food, delivered hot</h1>
        <p className="mt-2 text-white/85">{menu.open ? `Open now${today ? ` until ${today[1]}` : ""}.` : "We're closed right now."} Pay online or on delivery.</p>
      </section>
      {CATEGORIES.map((c) => (
        <section key={c.id} className="space-y-2">
          <h2 className="text-lg font-semibold">{c.name}</h2>
          {menu.items.filter((m) => m.category === c.id).map((m) => (
            <Card key={m.id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0"><p className="font-medium">{m.name}</p><p className="text-sm text-slate-600"><Money minor={m.priceMinor} />{!m.available && " · sold out"}</p></div>
              {qty(m.id) === 0 ? (
                <Button className="shrink-0" disabled={!m.available || !menu.open} onClick={() => basket.set(m.id, 1)}>Add</Button>
              ) : (
                <div className="flex shrink-0 items-center gap-2">
                  <Button variant="secondary" className="w-11 px-0" aria-label={`One less ${m.name}`} onClick={() => basket.set(m.id, qty(m.id) - 1)}>−</Button>
                  <span className="w-5 text-center tabular-nums">{qty(m.id)}</span>
                  <Button variant="secondary" className="w-11 px-0" aria-label={`One more ${m.name}`} onClick={() => basket.set(m.id, qty(m.id) + 1)}>+</Button>
                </div>
              )}
            </Card>
          ))}
        </section>
      ))}
      {items.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 border-t border-slate-200 bg-white p-3">
          <Link to="/checkout" className="mx-auto flex min-h-12 max-w-3xl items-center justify-between rounded-xl bg-brand px-4 font-semibold text-on-brand">
            <span>Checkout</span><Money minor={total} />
          </Link>
        </div>
      )}
    </div>
  );
}
