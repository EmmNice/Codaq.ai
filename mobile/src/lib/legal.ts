import * as WebBrowser from "expo-web-browser";
import { config } from "./config";

/** Policies published at <site>/legal/<slug> (apps/web/src/lib/legal.ts). */
export type LegalSlug = "terms" | "privacy" | "billing" | "acceptable-use" | "ai";

export const openLegal = (slug: LegalSlug) => WebBrowser.openBrowserAsync(`${config.siteUrl}/legal/${slug}`);
