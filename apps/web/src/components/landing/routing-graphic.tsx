"use client";

import { useEffect, useState } from "react";

const REQUESTS = [
  { prompt: "Make the header sticky", model: 0 },
  { prompt: "Build a CRM with login and a database", model: 1 },
  { prompt: "Redesign the billing system", model: 2 },
  { prompt: "Why is my build failing?", model: 0 },
] as const;

const MODELS = [
  { name: "Claude Haiku 4.5", note: "Small edits and questions", y: 52 },
  { name: "Claude Sonnet 4.6", note: "New apps and features", y: 132 },
  { name: "Claude Opus 4.6", note: "Large, complex changes", y: 212 },
];

/** A request goes to the router, which picks the cheapest model that can do the job. */
export function RoutingGraphic() {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setStep((s) => (s + 1) % REQUESTS.length), 2600);
    return () => clearInterval(t);
  }, []);
  const current = REQUESTS[step]!;

  return (
    <div className="w-full max-w-lg">
      <div className="truncate rounded-xl bg-black/30 px-4 py-3 font-mono text-sm text-white">
        <span className="text-white/60">›</span>{" "}
        <span key={step} className="inline-block animate-[fadeIn_.4s_ease]">
          {current.prompt}
        </span>
      </div>
      <svg viewBox="0 0 320 264" className="mt-2 w-full" role="img" aria-label="Requests are routed to the model that fits the task">
        <rect x="6" y="108" width="100" height="48" rx="12" fill="rgba(0,0,0,0.3)" stroke="rgba(255,255,255,0.7)" />
        <text x="56" y="129" textAnchor="middle" fill="#fff" fontSize="12" fontWeight="600">
          Router
        </text>
        <text x="56" y="145" textAnchor="middle" fill="rgba(255,255,255,0.7)" fontSize="10">
          Nova Micro
        </text>
        {MODELS.map((m, i) => {
          const active = current.model === i;
          return (
            <g key={m.name}>
              <path
                d={`M106 132 C 150 132, 150 ${m.y}, 190 ${m.y}`}
                fill="none"
                stroke={active ? "#fff" : "rgba(255,255,255,0.25)"}
                strokeWidth={active ? 2 : 1.25}
                strokeDasharray={active ? "6 6" : undefined}
                className={active ? "animate-flow" : undefined}
              />
              <rect x="190" y={m.y - 23} width="124" height="46" rx="10" fill={active ? "#fff" : "rgba(0,0,0,0.25)"} />
              <text x="252" y={m.y - 3} textAnchor="middle" fill={active ? "#0B0B0E" : "#fff"} fontSize="11.5" fontWeight="600">
                {m.name}
              </text>
              <text x="252" y={m.y + 12} textAnchor="middle" fill={active ? "#5a5a66" : "rgba(255,255,255,0.65)"} fontSize="9.5">
                {m.note}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
