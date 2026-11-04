import { cn } from "@codaq/ui";

/**
 * The model maker's logo next to a model name (Claude, GPT, Llama, Nova). Logos are from the
 * MIT-licensed @lobehub/icons set, served from /models. Anything else gets Codaq's mark.
 */
/** `mono`: a one-colour mark drawn in the text colour, so it reads on light and dark themes. */
const LOGOS: [RegExp, string, string, boolean][] = [
  [/^claude/i, "/models/claude.svg", "Claude", false],
  [/^gpt/i, "/models/openai.svg", "OpenAI", true],
  [/^llama/i, "/models/meta.svg", "Meta", false],
  [/nova/i, "/models/nova.svg", "Nova", false],
];

export function logoFor(name: string): { src: string; alt: string; mono: boolean } | null {
  const hit = LOGOS.find(([re]) => re.test(name.trim()));
  return hit ? { src: hit[1], alt: hit[2], mono: hit[3] } : null;
}

export function ModelLogo({ name, className }: { name: string; className?: string }) {
  const logo = logoFor(name);
  return (
    <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-md bg-white/[0.06]", className)}>
      {logo?.mono ? (
        <span aria-hidden className="size-4 bg-current text-white" style={{ maskImage: `url(${logo.src})`, WebkitMaskImage: `url(${logo.src})`, maskSize: "contain", WebkitMaskSize: "contain", maskRepeat: "no-repeat", WebkitMaskRepeat: "no-repeat" }} />
      ) : logo ? (
        // eslint-disable-next-line @next/next/no-img-element -- tiny static SVGs; the app is a static export
        <img src={logo.src} alt="" aria-hidden width={16} height={16} className="size-4" />
      ) : (
        <span className="text-[11px] font-bold text-pink">{name.slice(0, 1)}</span>
      )}
    </span>
  );
}
