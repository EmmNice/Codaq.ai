import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Nunito } from "next/font/google";
import "./globals.css";

const sans = Geist({ variable: "--font-geist-sans", subsets: ["latin"], display: "swap" });
const mono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"], display: "swap" });
const wordmark = Nunito({ variable: "--font-nunito", subsets: ["latin"], weight: ["800"], display: "swap" });

export const metadata: Metadata = {
  title: { default: "Codaq Console", template: "%s · Codaq Console" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#0B1120", colorScheme: "dark" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-scroll-behavior="smooth" className={`${sans.variable} ${mono.variable} ${wordmark.variable}`}>
      <body>{children}</body>
    </html>
  );
}
