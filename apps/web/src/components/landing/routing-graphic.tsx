"use client";

import { useEffect, useState } from "react";
import { cn } from "@codaq/ui";

const ROUTES = [
  { prompt: "Make the header sticky", model: 0 },
  { prompt: "Build a CRM with auth + database", model: 1 },
  { prompt: "Redesign the billing system", model: 2 },
  { prompt: "Why is my build failing?", model: 0 },
] as const;

const MODELS = [
  { name: "Haiku 4.5", note: "Edits & questions", y: 52 },
  { name: "Sonnet 4.6", note: "Full-stack builds", y: 132 },
  { name: "Opus 4.6", note: "When you pick it", y: 212 },
];

/** Prompt → Nova Micro router → the right model. Cycles through example prompts. */
export function RoutingGraphic() {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setStep((s) => (s + 1) % ROUTES.length), 2600);
    return () => clearInterval(t);
  }, []);
  const route = ROUTES[step]!;

  return (
    <div className="flex h-full flex-col">
      <div className="mb-4 truncate rounded-lg border border-line-soft bg-obsidian px-3 py-2 font-mono text-xs text-slate-2">
        <span className="text-pink">›</span> <span key={step} className="inline-block animate-[fadeIn_.4s_ease]">{route.prompt}</span>
      </div>
      <svg viewBox="0 0 300 264" className="w-full flex-1" role="img" aria-label="Smart model routing diagram">
        {/* Router node */}
        <g>
          <rect x="8" y="108" width="96" height="48" rx="12" fill="#16161D" stroke="#FF13F0" strokeOpacity="0.7" />
          <text x="56" y="128" textAnchor="middle" fill="#fff" fontSize="11" fontWeight="600">Router</text>
          <text x="56" y="144" textAnchor="middle" fill="#8A8A93" fontSize="9">Nova Micro</text>
        </g>
        {MODELS.map((m, i) => {
          const active = route.model === i;
          return (
            <g key={i}>
              <path
                d={`M104 132 C 150 132, 150 ${m.y}, 184 ${m.y}`}
                fill="none"
                stroke={active ? "#FF13F0" : "#2A2A36"}
                strokeWidth={active ? 2 : 1.25}
                strokeDasharray={active ? "6 6" : undefined}
                className={active ? "animate-flow" : undefined}
              />
              <rect
                x="184"
                y={m.y - 22}
                width="108"
                height="44"
                rx="10"
                fill={active ? "rgba(255,19,240,0.12)" : "#16161D"}
                stroke={active ? "#FF13F0" : "#2A2A36"}
              />
              <text x="238" y={m.y - 3} textAnchor="middle" fill="#fff" fontSize="11" fontWeight="600">
                {m.name}
              </text>
              <text x="238" y={m.y + 12} textAnchor="middle" fill={active ? "#FF7AF5" : "#8A8A93"} fontSize="9">
                {m.note}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="mt-3 flex items-center justify-between text-xs">
        <span className="text-slate">Routing cost per prompt</span>
        <span className={cn("font-mono text-success")}>≈ $0.0001</span>
      </div>
    </div>
  );
}
