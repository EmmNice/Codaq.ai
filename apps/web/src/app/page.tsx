import { Footer, FinalCta } from "@/components/landing/footer";
import { Hero } from "@/components/landing/hero";
import { MeetCodaq } from "@/components/landing/meet-codaq";
import { Navbar } from "@/components/landing/navbar";
import { Platform } from "@/components/landing/platform";
import { Pricing } from "@/components/landing/pricing";
import { RevealOnScroll } from "@/components/landing/reveal";
import { Templates } from "@/components/landing/templates";
import { SupportAssistant } from "@/components/support/assistant";

export default function LandingPage() {
  return (
    <>
      <Navbar />
      {/* Marketing content isn't selectable/copyable (feels like a product, not a document);
          the prompt box re-enables selection so people can edit what they type. */}
      <main className="select-none">
        <Hero />
        <MeetCodaq />
        <Templates />
        <Platform />
        <Pricing />
        <FinalCta />
      </main>
      <Footer />
      <RevealOnScroll />
      <SupportAssistant />
    </>
  );
}
