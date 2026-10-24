import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Nunito } from "next/font/google";
import { siteConfig } from "@/lib/site";
import { ThemeScope } from "@/components/theme-scope";
import { THEME_BOOT_SCRIPT } from "@/lib/theme-boot";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"], display: "swap" });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"], display: "swap" });
const nunito = Nunito({ variable: "--font-nunito", subsets: ["latin"], weight: ["700", "800"], display: "swap" });

export const metadata: Metadata = {
  metadataBase: new URL(siteConfig.url),
  title: {
    default: "Codaq.ai — Build with AI",
    template: "%s · Codaq.ai",
  },
  description: siteConfig.description,
  applicationName: "Codaq",
  keywords: ["AI app builder", "AI coding", "full-stack", "no-code", "Claude", "deploy", "Codaq"],
  openGraph: {
    type: "website",
    url: siteConfig.url,
    siteName: "Codaq.ai",
    title: "Codaq.ai — Build with AI",
    description: siteConfig.description,
  },
  twitter: { card: "summary_large_image", title: "Codaq.ai — Build with AI", description: siteConfig.description },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  themeColor: "#0B0B0E",
  colorScheme: "dark light",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" data-scroll-behavior="smooth" className={`${geistSans.variable} ${geistMono.variable} ${nunito.variable}`} suppressHydrationWarning>
      <head>
        {/* Enables scroll-reveal only when JS is running, so content is never hidden without it. */}
        <script dangerouslySetInnerHTML={{ __html: "document.documentElement.classList.add('js')" }} />
        {/* Light / dark / system theme for the signed-in app, applied before first paint. Public pages are always light. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>
        <ThemeScope />
        {children}
      </body>
    </html>
  );
}
