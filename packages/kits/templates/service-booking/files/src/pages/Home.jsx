import { Link } from "react-router-dom";
import { Card, Money } from "../components/ui.jsx";
import { DEPOSIT_PERCENT } from "../config.js";
import { SERVICES, STAFF } from "../data/services.js";

const hours = (min) => (min >= 60 ? `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ""}` : `${min}m`);

export default function Home() {
  return (
    <div className="space-y-6">
      <section className="rounded-3xl bg-brand px-5 py-8 text-on-brand">
        <h1 className="text-3xl font-bold tracking-tight">Book your next appointment in under a minute</h1>
        <p className="mt-2 text-white/85">Pick a service and a time that suits you. {DEPOSIT_PERCENT > 0 ? `A ${DEPOSIT_PERCENT}% deposit holds your slot; ` : ""}we'll send a reminder the day before.</p>
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Services</h2>
        {SERVICES.map((s) => (
          <Card key={s.id} className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-medium">{s.name}</p>
              <p className="text-sm text-slate-600"><Money minor={s.priceMinor} /> · {hours(s.durationMin)} · with {s.staff.map((id) => STAFF.find((x) => x.id === id)?.name).join(" or ")}</p>
            </div>
            <Link to={`/book/${s.id}`} className="shrink-0 rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-on-brand">Book now</Link>
          </Card>
        ))}
      </section>
    </div>
  );
}
