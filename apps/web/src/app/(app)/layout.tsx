import type { Metadata } from "next";
import { SessionProvider } from "@/components/app/session";
import { AppShell } from "@/components/app/sidebar";

export const metadata: Metadata = { robots: { index: false, follow: false } };

/** The session and the app shell live here, so moving between pages never remounts them. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <AppShell>{children}</AppShell>
    </SessionProvider>
  );
}
