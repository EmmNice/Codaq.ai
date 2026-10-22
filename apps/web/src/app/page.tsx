import { Bento } from "@/components/landing/bento";
import { Footer, FinalCta } from "@/components/landing/footer";
import { Hero } from "@/components/landing/hero";
import { HowItWorks } from "@/components/landing/how-it-works";
import { Infrastructure } from "@/components/landing/infrastructure";
import { Navbar } from "@/components/landing/navbar";
import { Pricing } from "@/components/landing/pricing";
import { RevealOnScroll } from "@/components/landing/reveal";
import { Security } from "@/components/landing/security";

export default function LandingPage() {
  return (
    <>
      <Navbar />
      <main>
        <Hero />
        <HowItWorks />
        <Bento />
        <Infrastructure />
        <Pricing />
        <Security />
        <FinalCta />
      </main>
      <Footer />
      <RevealOnScroll />
    </>
  );
}
