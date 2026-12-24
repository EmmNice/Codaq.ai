import { cn } from "@codaq/ui";
import type { CaseSeverity } from "@/lib/admin-api";

export const SEVERITIES: CaseSeverity[] = ["low", "medium", "high", "critical"];

const SEVERITY_TONE: Record<CaseSeverity, string> = {
  critical: "border-danger/60 bg-danger/10 text-danger",
  high: "border-warning/50 text-warning",
  medium: "border-line text-slate-2",
  low: "border-line text-slate",
};

export function Severity({ value }: { value: CaseSeverity }) {
  return <span className={cn("inline-flex rounded-full border px-2 py-0.5 text-[11px] capitalize", SEVERITY_TONE[value])}>{value}</span>;
}
