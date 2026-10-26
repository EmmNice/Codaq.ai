"use client";

import { useSyncExternalStore } from "react";

type Connection = EventTarget & { effectiveType?: string; saveData?: boolean };
const connection = (): Connection | undefined => (typeof navigator === "undefined" ? undefined : (navigator as Navigator & { connection?: Connection }).connection);

/** True on 2G/3G or with Data Saver on (Network Information API; unknown = not slow). */
export function isSlowNetwork(): boolean {
  const c = connection();
  return Boolean(c && (c.saveData || ["slow-2g", "2g", "3g"].includes(c.effectiveType ?? "")));
}

/**
 * Slow or metered connection: skip decorative downloads (background photos, autoplaying
 * media) so the page is usable sooner. Server render and first paint assume a normal network.
 */
export function useSlowNetwork(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const c = connection();
      c?.addEventListener("change", cb);
      return () => c?.removeEventListener("change", cb);
    },
    isSlowNetwork,
    () => false,
  );
}
