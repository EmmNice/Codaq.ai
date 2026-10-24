import * as WebBrowser from "expo-web-browser";
import { config } from "./config";

/**
 * Same as apps/web/src/lib/legal-version.ts: bumped when the Terms change materially and recorded
 * with each new account (POST /auth/signup termsVersion). Keep the two in step.
 */
export const TERMS_VERSION = "2026-10-24";

/** Policies published at <site>/legal/<slug> (apps/web/src/lib/legal.ts). */
export type LegalSlug = "terms" | "privacy" | "billing" | "acceptable-use" | "ai";

export const openLegal = (slug: LegalSlug) => WebBrowser.openBrowserAsync(`${config.siteUrl}/legal/${slug}`);
