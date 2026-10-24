import { cn } from "@codaq/ui";

/**
 * The example app shown on the landing page: a company revenue dashboard. Drawn in HTML and SVG
 * rather than a screenshot, so the text stays sharp on every screen and it loads instantly.
 * Fixed light colours: it's a picture of a customer's app, not part of Codaq's own theme.
 */
const KPIS = [
  { label: "Revenue", value: "$1.28M", delta: "+18.2%" },
  { label: "Active accounts", value: "2,431", delta: "+6.4%" },
  { label: "Churn", value: "1.9%", delta: "-0.3%" },
];

const ROWS = [
  { name: "Acme Logistics", plan: "Enterprise", mrr: "$12,400", status: "Active" },
  { name: "Brightline Health", plan: "Growth", mrr: "$4,850", status: "Active" },
  { name: "Harbor Retail", plan: "Enterprise", mrr: "$9,920", status: "Trial" },
];

const POINTS = [18, 26, 22, 34, 31, 42, 39, 51, 48, 58, 63, 72];

export function DashboardMock({ className, compact = false }: { className?: string; compact?: boolean }) {
  const w = 300;
  const h = 90;
  const step = w / (POINTS.length - 1);
  const y = (v: number) => h - (v / 80) * h;
  const line = POINTS.map((v, i) => `${i ? "L" : "M"}${(i * step).toFixed(1)},${y(v).toFixed(1)}`).join(" ");

  return (
    <div className={cn("flex h-full w-full bg-[#f7f8fb] text-left text-[#111827]", className)} aria-label="Example revenue dashboard built with Codaq" role="img">
      {!compact && (
        <aside className="hidden w-[22%] shrink-0 flex-col gap-1.5 border-r border-[#e5e7eb] bg-white p-3 sm:flex">
          <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold">
            <span className="size-3 rounded bg-[#4f46e5]" /> Northwind
          </p>
          {["Overview", "Revenue", "Accounts", "Reports", "Settings"].map((item, i) => (
            <span key={item} className={cn("rounded px-2 py-1 text-[10px]", i === 0 ? "bg-[#eef2ff] font-medium text-[#4338ca]" : "text-[#6b7280]")}>
              {item}
            </span>
          ))}
        </aside>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-3">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[12px] font-semibold">Revenue overview</p>
            <p className="text-[9px] text-[#6b7280]">Last 12 months</p>
          </div>
          <span className="rounded-md bg-[#4f46e5] px-2 py-1 text-[9px] font-medium text-white">Export</span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {KPIS.map((k) => (
            <div key={k.label} className="rounded-lg border border-[#e5e7eb] bg-white p-2">
              <p className="truncate text-[9px] text-[#6b7280]">{k.label}</p>
              <p className="text-[13px] font-semibold">{k.value}</p>
              <p className="text-[9px] font-medium text-[#059669]">{k.delta}</p>
            </div>
          ))}
        </div>
        <div className="rounded-lg border border-[#e5e7eb] bg-white p-2">
          <svg viewBox={`0 0 ${w} ${h}`} className="h-auto w-full" aria-hidden>
            <defs>
              <linearGradient id="dash-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#6366f1" stopOpacity="0.28" />
                <stop offset="1" stopColor="#6366f1" stopOpacity="0" />
              </linearGradient>
            </defs>
            <path d={`${line} L${w},${h} L0,${h} Z`} fill="url(#dash-fill)" />
            <path d={line} fill="none" stroke="#4f46e5" strokeWidth="2" strokeLinejoin="round" />
          </svg>
        </div>
        {!compact && (
          <div className="rounded-lg border border-[#e5e7eb] bg-white">
            {ROWS.map((r) => (
              <div key={r.name} className="flex items-center justify-between gap-2 border-b border-[#f1f2f5] px-2 py-1.5 text-[9.5px] last:border-0">
                <span className="truncate font-medium">{r.name}</span>
                <span className="hidden text-[#6b7280] sm:inline">{r.plan}</span>
                <span>{r.mrr}</span>
                <span className={cn("rounded-full px-1.5 py-0.5 text-[8.5px] font-medium", r.status === "Active" ? "bg-[#ecfdf5] text-[#047857]" : "bg-[#fef3c7] text-[#92400e]")}>{r.status}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
