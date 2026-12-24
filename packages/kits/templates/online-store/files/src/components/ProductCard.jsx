import { useState } from "react";
import { cart } from "../lib/cart.js";
import { Badge, Button, Card, Money } from "./ui.jsx";

/** Initials tile instead of photos: nothing extra to download on slow networks. */
function Tile({ name }) {
  const initials = name.split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  return <div className="flex aspect-[4/3] items-center justify-center rounded-xl bg-brand-soft text-2xl font-bold text-brand" aria-hidden="true">{initials}</div>;
}

export default function ProductCard({ product }) {
  const [added, setAdded] = useState(false);
  const soldOut = product.stock <= 0;
  return (
    <Card className="flex flex-col gap-3 p-3">
      <Tile name={product.name} />
      <div className="flex-1">
        <h3 className="text-sm font-semibold leading-snug text-slate-900">{product.name}</h3>
        <p className="mt-1 text-base font-bold text-slate-900"><Money minor={product.priceMinor} /></p>
        {soldOut ? <Badge tone="red">Sold out</Badge> : product.stock <= 5 ? <Badge tone="amber">Only {product.stock} left</Badge> : null}
      </div>
      <Button
        variant={added ? "secondary" : "primary"}
        disabled={soldOut}
        onClick={() => {
          cart.add(product.id);
          setAdded(true);
          setTimeout(() => setAdded(false), 1200);
        }}
      >
        {soldOut ? "Sold out" : added ? "Added ✓" : "Add to cart"}
      </Button>
    </Card>
  );
}
