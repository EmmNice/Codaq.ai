"use client";

import { useEffect, useState } from "react";

const START = 5;

/** Counts down like the balance in the editor does while code is being written. */
export function CreditMeter() {
  const [balance, setBalance] = useState(START);

  useEffect(() => {
    const t = setInterval(() => {
      setBalance((b) => (b <= 4.62 ? START : Math.round((b - 0.0137) * 10_000) / 10_000));
    }, 120);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="w-full max-w-sm">
      <div className="flex items-baseline justify-between">
        <span className="font-mono text-xs tracking-[0.2em] text-white/70 uppercase">Credit</span>
        <span className="font-mono text-2xl text-white tabular-nums">
          ${balance.toFixed(2)}
          <span className="text-base text-white/60"> / $5.00</span>
        </span>
      </div>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-black/25">
        <div className="h-full rounded-full bg-white transition-[width] duration-150" style={{ width: `${(balance / START) * 100}%` }} />
      </div>
      <p className="mt-3 text-sm text-white/75">You see the cost of every change as it happens.</p>
    </div>
  );
}
