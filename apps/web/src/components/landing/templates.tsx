"use client";

import Image from "next/image";
import { useState } from "react";
import { cn } from "@codaq/ui";

type Category = "Featured" | "Websites" | "Dashboards" | "Mobile" | "Internal tools";

interface Template {
  slug: string;
  title: string;
  description: string;
  categories: Category[];
  prompt: string;
}

/** Examples of what Codaq builds. Covers live in /public/images/templates/<slug>.jpg. */
const TEMPLATES: Template[] = [
  {
    slug: "analytics-dashboard",
    title: "SaaS analytics",
    description: "KPIs, revenue chart and customer table",
    categories: ["Featured", "Dashboards"],
    prompt: "Build a SaaS analytics dashboard with a sidebar, four KPI cards, a 12-month revenue chart and a table of recent customers.",
  },
  {
    slug: "crm-pipeline",
    title: "Sales pipeline",
    description: "Deal board with stages and owners",
    categories: ["Featured", "Internal tools"],
    prompt: "Build a CRM deals pipeline board with Lead, Qualified, Proposal and Won columns, deal cards with value and owner, and search.",
  },
  {
    slug: "fitness-app",
    title: "Fitness tracker",
    description: "Mobile home screen with goals and workouts",
    categories: ["Featured", "Mobile"],
    prompt: "Build a mobile-first fitness tracker with a daily step goal ring, today's workouts and a weekly activity chart.",
  },
  {
    slug: "restaurant-menu",
    title: "Restaurant",
    description: "Menu, reservations and opening hours",
    categories: ["Featured", "Websites"],
    prompt: "Build a website for an Italian restaurant with a hero and booking button, a menu with prices, opening hours and location.",
  },
  {
    slug: "portfolio",
    title: "Designer portfolio",
    description: "Case studies, about and contact",
    categories: ["Featured", "Websites"],
    prompt: "Build a minimal portfolio for a product designer with an intro, a grid of case studies, an about section and a contact form.",
  },
];

const CATEGORIES: Category[] = ["Featured", "Websites", "Dashboards", "Mobile", "Internal tools"];

export function Templates() {
  const [category, setCategory] = useState<Category>("Featured");
  const list = TEMPLATES.filter((t) => t.categories.includes(category));

  return (
    <section className="border-y border-line-soft bg-charcoal-2 py-24 sm:py-28">
      <div className="mx-auto max-w-6xl px-5">
        <h2 data-reveal className="text-4xl font-medium tracking-tight text-white sm:text-5xl">
          Start from a template
        </h2>
        <div data-reveal className="mt-8 flex flex-wrap gap-2.5" role="tablist" aria-label="Template categories">
          {CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              role="tab"
              aria-selected={category === c}
              onClick={() => setCategory(c)}
              className={cn(
                "rounded-full border px-5 py-2.5 text-[15px] transition",
                category === c ? "border-white bg-white text-obsidian" : "border-line text-slate-2 hover:border-slate hover:text-white",
              )}
            >
              {c}
            </button>
          ))}
        </div>

        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((t) => (
            <div key={t.slug}>
              <div className="relative aspect-[4/3] overflow-hidden rounded-2xl border border-line bg-charcoal">
                {/* Zoomed to the top of the page so its text is readable on a phone. */}
                <Image
                  src={`/images/templates/${t.slug}.jpg`}
                  alt={`${t.title} example`}
                  fill
                  sizes="(min-width: 1024px) 480px, (min-width: 640px) 66vw, 130vw"
                  className="origin-top scale-[1.35] object-cover object-top"
                />
              </div>
              <div className="mt-4">
                <p className="text-lg text-white">{t.title}</p>
                <p className="text-sm text-slate">{t.description}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
