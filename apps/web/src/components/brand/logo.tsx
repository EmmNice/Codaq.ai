import { useId } from "react";
import { cn } from "@/lib/cn";

/**
 * Codaq mark: a chamfered ribbon "C" with folded inner facets and a four-point sparkle.
 * Pure SVG so it stays crisp at every size and can be animated with CSS.
 */
export function LogoMark({
  className,
  glow = true,
  animated = false,
  title = "Codaq",
}: {
  className?: string;
  glow?: boolean;
  animated?: boolean;
  title?: string;
}) {
  const id = useId().replace(/:/g, "");
  const face = `face-${id}`;
  const fold = `fold-${id}`;
  const star = `star-${id}`;
  const blur = `glow-${id}`;

  return (
    <svg viewBox="0 0 100 100" role="img" aria-label={title} className={cn("shrink-0", className)}>
      <defs>
        <linearGradient id={face} x1="15" y1="10" x2="85" y2="90" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#FF5BE6" />
          <stop offset="0.5" stopColor="#FF13F0" />
          <stop offset="1" stopColor="#D10FC4" />
        </linearGradient>
        {/* Darker gradient on the inner diagonals reads as the ribbon folding over itself. */}
        <linearGradient id={fold} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#5A0057" stopOpacity="0.85" />
          <stop offset="1" stopColor="#FF13F0" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={star} cx="0.5" cy="0.5" r="0.6">
          <stop offset="0" stopColor="#FF9AF5" />
          <stop offset="1" stopColor="#FF13F0" />
        </radialGradient>
        {glow && (
          <filter id={blur} x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="5" result="b" />
            <feColorMatrix in="b" type="matrix" values="1 0 0 0 0  0 0.08 0 0 0  0 0 0.94 0 0  0 0 0 0.75 0" />
            <feMerge>
              <feMergeNode />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        )}
      </defs>

      <g filter={glow ? `url(#${blur})` : undefined} className={animated ? "animate-logo-pulse" : undefined}>
        {/* Ribbon body */}
        <path
          d="M74 30 L60 18.5 H40 L22.5 32 V68 L40 81.5 H60 L74 70"
          fill="none"
          stroke={`url(#${face})`}
          strokeWidth="15"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Folded facets on the top-right and bottom-right returns */}
        <path d="M60 18.5 L74 30" stroke={`url(#${fold})`} strokeWidth="15" strokeLinecap="round" opacity="0.9" />
        <path d="M60 81.5 L74 70" stroke={`url(#${fold})`} strokeWidth="15" strokeLinecap="round" opacity="0.9" />
        {/* Inner fold shadow along the left wall */}
        <path d="M30 34 V66" stroke="#000" strokeOpacity="0.28" strokeWidth="3" strokeLinecap="round" />
        {/* Sparkle */}
        <path
          d="M47 33 C48.2 44.5 51.5 48.4 62 50 C51.5 51.6 48.2 55.5 47 67 C45.8 55.5 42.5 51.6 32 50 C42.5 48.4 45.8 44.5 47 33 Z"
          fill={`url(#${star})`}
          className={animated ? "animate-sparkle origin-[47px_50px]" : undefined}
        />
      </g>
    </svg>
  );
}

export function Wordmark({ className, showTld = true }: { className?: string; showTld?: boolean }) {
  return (
    <span className={cn("font-wordmark font-extrabold tracking-tight text-white", className)}>
      Codaq{showTld && <span className="text-pink">.ai</span>}
    </span>
  );
}

export function Logo({
  className,
  markClassName,
  textClassName,
  tagline = false,
}: {
  className?: string;
  markClassName?: string;
  textClassName?: string;
  tagline?: boolean;
}) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <LogoMark className={cn("size-8", markClassName)} />
      <span className="flex flex-col leading-none">
        <Wordmark className={cn("text-xl", textClassName)} />
        {tagline && (
          <span className="mt-1.5 text-[0.55rem] font-medium tracking-[0.5em] text-pink">BUILD · WITH · AI</span>
        )}
      </span>
    </span>
  );
}
