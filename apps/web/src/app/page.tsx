import { Footer, FinalCta } from "@/components/landing/footer";
import { Hero } from "@/components/landing/hero";
import { MeetCodaq } from "@/components/landing/meet-codaq";
import { Navbar } from "@/components/landing/navbar";
import { Platform } from "@/components/landing/platform";
import { Pricing } from "@/components/landing/pricing";
import { RevealOnScroll } from "@/components/landing/reveal";
import { Templates } from "@/components/landing/templates";

export default function LandingPage() {
  return (
    <>
      <Navbar />
      <main>
        <Hero />
        <MeetCodaq />
        <Templates />
        <Platform />
        <Pricing />
        <FinalCta />
      </main>
      <Footer />
      <RevealOnScroll />
    </>
  );
}
