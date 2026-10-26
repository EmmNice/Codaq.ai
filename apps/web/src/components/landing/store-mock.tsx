/* eslint-disable @next/next/no-img-element -- small local photos inside a drawn mock-up */
import { cn } from "@codaq/ui";

/**
 * The example app on the landing page: an online store for a clothing brand. Drawn in HTML
 * (so the text is sharp on every screen) with small local photos. Fixed colours: it's a picture
 * of a customer's app, not part of Codaq's theme.
 */
const PRODUCTS = [
  { name: "Wool overcoat", price: "$240", img: "/images/store/coat.webp" },
  { name: "Court sneaker", price: "$120", img: "/images/store/sneaker.webp" },
  { name: "Acetate sunglasses", price: "$85", img: "/images/store/sunglasses.webp" },
];

export function StoreMock({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <div className={cn("flex h-full w-full flex-col bg-[#faf8f5] text-left text-[#1c1917]", className)} role="img" aria-label="Example clothing store built with Codaq">
      <div className="flex items-center justify-between border-b border-[#ece7e1] px-3 py-2">
        <span className="font-serif text-[12px] font-semibold tracking-[0.18em]">MAISON NOIR</span>
        {!compact && (
          <span className="hidden gap-3 text-[9px] text-[#57534e] sm:flex">
            <span>New in</span>
            <span>Women</span>
            <span>Men</span>
            <span>Journal</span>
          </span>
        )}
        <span className="rounded-full bg-[#1c1917] px-2 py-0.5 text-[8.5px] font-medium text-white">Bag (2)</span>
      </div>
      <div className={cn("grid flex-1 gap-3 p-3", compact ? "grid-cols-1" : "grid-cols-[1fr_1.05fr]")}>
        <div className="flex flex-col justify-center">
          <p className="text-[8px] font-semibold tracking-[0.2em] text-[#a16207]">AUTUMN / WINTER</p>
          <p className="mt-1 font-serif text-[19px] leading-[1.05] font-semibold">The autumn edit is here.</p>
          <p className="mt-1.5 text-[9px] leading-snug text-[#57534e]">Considered pieces in wool, leather and cotton, made to last more than a season.</p>
          <div className="mt-2 flex gap-1.5">
            <span className="rounded-full bg-[#1c1917] px-2.5 py-1 text-[8.5px] font-medium text-white">Shop the edit</span>
            <span className="rounded-full border border-[#d6d3d1] px-2.5 py-1 text-[8.5px]">Lookbook</span>
          </div>
        </div>
        {!compact && (
          <div className="overflow-hidden rounded-md">
            <img src="/images/store/hero.webp" alt="" className="h-full w-full object-cover" loading="lazy" decoding="async" />
          </div>
        )}
      </div>
      <div className="grid grid-cols-3 gap-2 px-3 pb-3">
        {PRODUCTS.map((p) => (
          <div key={p.name} className="overflow-hidden rounded-md border border-[#ece7e1] bg-white">
            <img src={p.img} alt="" className="aspect-square w-full object-cover" loading="lazy" decoding="async" />
            <div className="px-1.5 py-1">
              <p className="truncate text-[8.5px] font-medium">{p.name}</p>
              <p className="text-[8.5px] text-[#57534e]">{p.price}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
