import { useEffect, useMemo, useState } from "react";
import ProductCard from "../components/ProductCard.jsx";
import { Button, Empty, ErrorNote, Input, Spinner } from "../components/ui.jsx";
import { TAGLINE } from "../config.js";
import { CATEGORIES } from "../data/catalog.js";
import { getProducts } from "../lib/store-api.js";

export default function Home() {
  const [products, setProducts] = useState(null);
  const [error, setError] = useState(null);
  const [category, setCategory] = useState("all");
  const [search, setSearch] = useState("");

  const load = () => {
    setError(null);
    getProducts().then(setProducts, setError);
  };
  useEffect(load, []);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (products ?? []).filter((p) => (category === "all" || p.category === category) && (!q || p.name.toLowerCase().includes(q)));
  }, [products, category, search]);

  return (
    <div className="space-y-6">
      <section className="rounded-3xl bg-brand px-5 py-8 text-on-brand sm:px-8">
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Shop groceries in minutes</h1>
        <p className="mt-2 max-w-xl text-white/85">{TAGLINE} Pay online with card, transfer or USSD, or pay on delivery.</p>
      </section>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <Input type="search" placeholder="Search products" aria-label="Search products" value={search} onChange={(e) => setSearch(e.target.value)} className="sm:max-w-xs" />
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="tablist" aria-label="Categories">
          {[{ id: "all", name: "All" }, ...CATEGORIES].map((c) => (
            <button
              key={c.id}
              role="tab"
              aria-selected={category === c.id}
              onClick={() => setCategory(c.id)}
              className={`min-h-11 whitespace-nowrap rounded-full px-4 text-sm font-medium ${category === c.id ? "bg-slate-900 text-white" : "bg-white text-slate-700 ring-1 ring-slate-200"}`}
            >
              {c.name}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div className="space-y-3">
          <ErrorNote error={error} />
          <Button variant="secondary" onClick={load}>Try again</Button>
        </div>
      ) : !products ? (
        <div className="flex justify-center py-12"><Spinner /></div>
      ) : shown.length === 0 ? (
        <Empty title="No products found">Try another search or category.</Empty>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {shown.map((p) => <ProductCard key={p.id} product={p} />)}
        </div>
      )}
    </div>
  );
}
