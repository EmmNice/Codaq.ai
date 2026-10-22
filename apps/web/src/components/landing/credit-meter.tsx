"use client";

import { useEffect, useState } from "react";

/** Animated balance that drops as a generation "streams", then resets — mirrors the IDE counter. */
export function CreditMeter() {
  const start = 5;
  const [balance, setBalance] = useState(start);

  useEffect(() => {
    const t = setInterval(() => {
      setBalance((b) => (b <= 4.62 ? start : Math.round((b - 0.0137) * 10_000) / 10_000));
    }, 120);
    return () => clearInterval(t);
  }, []);

  const pct = (balance / start) * 100;
  return (
    <div className="rounded-xl border border-line-soft bg-obsidian p-4">
      <div className="flex items-baseline justify-between">
        <span className="text-xs text-slate">AI credit balance</span>
        <span className="font-mono text-sm text-white tabular-nums">
          <span className="text-pink">${balance.toFixed(2)}</span>
          <span className="text-slate"> / $5.00</span>
        </span>
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-line">
        <div
          className="h-full rounded-full bg-gradient-to-r from-pink-600 to-pink shadow-[0_0_12px_rgb(255_19_240/0.8)] transition-[width] duration-150"
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="mt-3 text-[11px] text-slate">Live cost per generation — you always see exactly what you spend.</p>
    </div>
  );
}
