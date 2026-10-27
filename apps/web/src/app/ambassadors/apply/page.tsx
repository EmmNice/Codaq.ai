import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { MarketingPage } from "@/components/marketing/page-shell";
import { AmbassadorApply } from "./ambassador-apply";

export const metadata: Metadata = { title: "Apply to become a Codaq Ambassador", description: "Apply to the Codaq Ambassador program." };

/** The Ambassador application on its own page: sign in first, then the form opens prefilled. */
export default function ApplyPage() {
  return (
    <MarketingPage eyebrow="Ambassador program" title="Apply to become an Ambassador" intro="It takes about five minutes. Sign in with your Codaq account and we'll fill in your email and username. We read every application." cta={false}>
      <section id="apply" className="mx-auto max-w-2xl px-5 pt-12 pb-24">
        <Link href="/ambassadors" className="mb-6 inline-flex items-center gap-1.5 text-sm text-slate hover:text-white">
          <ArrowLeft className="size-4" /> About the program
        </Link>
        <AmbassadorApply />
      </section>
    </MarketingPage>
  );
}
