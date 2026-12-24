"use client";

/**
 * In-app navigation history, so "Back" returns to the page the user actually came from
 * (Library → project → Back goes to Library, not Home). The trail lives in sessionStorage
 * (per tab) and is recorded by <NavTracker/> in the app layout on every route change.
 */
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect } from "react";

const KEY = "codaq:trail";
const MAX = 40;

function readTrail(): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}
function writeTrail(t: string[]) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(t.slice(-MAX)));
  } catch {
    /* storage unavailable */
  }
}

/** Records each route (path + query) the user visits in this tab. */
export function useNavTracker() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  useEffect(() => {
    const here = search ? `${pathname}?${search}` : pathname;
    const trail = readTrail();
    if (trail[trail.length - 1] === here) return;
    // Browser Back/forward: we're returning to the previous entry, so pop instead of push.
    if (trail[trail.length - 2] === here) trail.pop();
    else trail.push(here);
    writeTrail(trail);
  }, [pathname, search]);
}

/**
 * Returns a function that goes back one step in the app's own history, or to `fallback`
 * when there is nothing to go back to (e.g. the page was opened from a link or bookmark).
 */
export function useBack(fallback = "/home") {
  const router = useRouter();
  return useCallback(() => {
    // Go to the page the trail recorded, not the browser's previous entry: pages that use
    // router.replace (sign-in, billing return, support, Git callbacks) make browser history skip
    // pages, and a tab opened from a link inherits the trail but has no history at all, so
    // router.back() could land somewhere else (e.g. Support) or do nothing.
    const trail = readTrail();
    const here = `${window.location.pathname}${window.location.search}`;
    while (trail.length && trail[trail.length - 1] === here) trail.pop();
    let target: string | undefined;
    while (trail.length) {
      const prev = trail[trail.length - 1]!;
      if (!SKIP.test(prev.split("?")[0]!)) {
        target = prev;
        break;
      }
      trail.pop();
    }
    // Leave the target as the last entry so the tracker doesn't record it twice.
    writeTrail(trail);
    router.push(target ?? fallback);
  }, [router, fallback]);
}

/** Never "go back" to these: auth screens and one-time return pages. */
const SKIP = /^\/(login|signup|forgot-password|onboarding|integrations\/(github|gitlab)\/callback|invite)(\/|$)/;

/** Label for the previous in-app page, e.g. "Library", for Back buttons. */
export function previousLabel(fallback = "Home"): string {
  if (typeof window === "undefined") return fallback;
  const prev = readTrail()
    .slice(0, -1)
    .reverse()
    .map((e) => e.split("?")[0]!)
    .find((e) => !SKIP.test(e));
  const names: Record<string, string> = {
    "/home": "Home",
    "/projects": "Library",
    "/deployments": "Deployments",
    "/integrations": "Integrations",
    "/import": "Import",
    "/settings": "Settings",
    "/billing": "Billing",
    "/support": "Support",
  };
  return (prev && names[prev]) || fallback;
}
