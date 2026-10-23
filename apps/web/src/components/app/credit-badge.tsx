import { formatUsd } from "@codaq/core";
import { cn } from "@codaq/ui";

/** "$4.85 / $5.00" — floors so users never see more than they have. */
export function CreditBadge({ balanceMicro, totalMicro, className, live }: {
  balanceMicro: number;
  totalMicro: number;
  className?: string;
  live?: boolean;
}) {
  const low = balanceMicro < 500_000;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 rounded-full border px-3 py-1 font-mono text-xs tabular-nums",
        low ? "border-warning/50 bg-warning/10 text-warning" : "border-pink/40 bg-pink/10 text-white",
        className,
      )}
      title="AI credit balance"
    >
      <span className={cn("size-1.5 rounded-full", low ? "bg-warning" : "bg-pink", live && "animate-pulse")} />
      <span className={low ? "" : "text-pink"}>{formatUsd(balanceMicro)}</span>
      {totalMicro > 0 && <span className="text-slate">/ {formatUsd(totalMicro)}</span>}
    </span>
  );
}
