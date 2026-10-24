import type { Metadata } from "next";
import Link from "next/link";
import { BookOpen, LifeBuoy, MessageCircle } from "lucide-react";
import { ContactForm } from "@/components/marketing/contact-form";
import { MarketingPage } from "@/components/marketing/page-shell";

export const metadata: Metadata = { title: "Contact", description: "Send a message to the Codaq team." };

export default function ContactPage() {
  return (
    <MarketingPage eyebrow="Contact" title="Talk to us" intro="Questions about plans, a problem with your account, or something else? Send us a message and our team will reply by email." cta={false}>
      <section className="mx-auto grid max-w-6xl gap-8 px-5 py-16 lg:grid-cols-[1fr_320px]">
        <ContactForm />
        <aside className="space-y-4">
          {[
            { icon: MessageCircle, title: "Need an answer now?", body: "Open Help at the bottom right of any page. The assistant knows Codaq inside out and answers straight away." },
            { icon: BookOpen, title: "Documentation", body: "Guides for building, publishing, billing and your account.", href: "/docs", link: "Read the docs" },
            { icon: LifeBuoy, title: "Already a customer?", body: "Sign in and use the Support page to follow your requests, or report a bug from inside a project.", href: "/login", link: "Log in" },
          ].map(({ icon: Icon, title, body, href, link }) => (
            <div key={title} className="card p-5">
              <Icon className="size-5 text-pink" strokeWidth={1.75} />
              <p className="mt-3 font-medium text-white">{title}</p>
              <p className="mt-1 text-sm text-slate">{body}</p>
              {href && (
                <Link href={href} className="mt-2 inline-block text-sm text-pink hover:underline">
                  {link}
                </Link>
              )}
            </div>
          ))}
          <p className="px-1 text-xs text-slate">Codaq is a product of ENICE Technology Limited, Nigeria.</p>
        </aside>
      </section>
    </MarketingPage>
  );
}
