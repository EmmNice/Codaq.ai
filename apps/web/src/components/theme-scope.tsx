"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { apply } from "@/lib/theme";

/**
 * Re-applies the theme on every page change: moving from the app to the landing page (or back)
 * without a full reload must switch between the account's theme and the public dark design.
 */
export function ThemeScope() {
  const path = usePathname();
  useEffect(() => apply(), [path]);
  return null;
}
