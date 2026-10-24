import type { LucideIcon } from "lucide-react";

export interface FeatureItem {
  icon: LucideIcon;
  title: string;
  body: string;
  points?: string[];
}

/** A section of the Features and Platform pages: a heading and detailed cards. */
export function FeatureSection({ id, eyebrow, title, intro, items }: { id: string; eyebrow: string; title: string; intro: string; items: FeatureItem[] }) {
  return (
    <section id={id} className="scroll-mt-24 border-t border-line-soft py-20">
      <div className="mx-auto max-w-6xl px-5">
        <div data-reveal className="max-w-2xl">
          <p className="eyebrow">{eyebrow}</p>
          <h2 className="mt-3 text-3xl font-medium tracking-tight text-white sm:text-4xl">{title}</h2>
          <p className="mt-4 text-lg text-slate">{intro}</p>
        </div>
        <div className="mt-10 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {items.map(({ icon: Icon, title: t, body, points }) => (
            <article key={t} data-reveal className="card p-6">
              <span className="inline-flex size-10 items-center justify-center rounded-xl bg-pink/10 text-pink">
                <Icon className="size-5" strokeWidth={1.75} />
              </span>
              <h3 className="mt-4 text-lg font-semibold text-white">{t}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-2">{body}</p>
              {points && (
                <ul className="mt-3 space-y-1.5 text-sm text-slate">
                  {points.map((p) => (
                    <li key={p} className="flex gap-2">
                      <span className="mt-2 size-1 shrink-0 rounded-full bg-pink" /> {p}
                    </li>
                  ))}
                </ul>
              )}
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
