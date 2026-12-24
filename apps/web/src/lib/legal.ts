/** Codaq's legal documents (Markdown in apps/web/content/legal). Server-only: read at build time. */
import fs from "node:fs";
import path from "node:path";

export interface LegalDoc {
  slug: string;
  title: string;
  summary: string;
}

export const LEGAL_DOCS: LegalDoc[] = [
  { slug: "terms", title: "Terms of Service", summary: "The agreement for using Codaq." },
  { slug: "privacy", title: "Privacy Policy", summary: "What personal information we collect, why, and your rights." },
  { slug: "billing", title: "Billing, Subscription and Refund Policy", summary: "Plans, renewals, credit, cancellation and refunds." },
  { slug: "acceptable-use", title: "Acceptable Use Policy", summary: "What you must not do with Codaq." },
  { slug: "ai", title: "AI Usage and Disclaimer", summary: "How Codaq uses AI and what you're responsible for." },
  { slug: "intellectual-property", title: "Intellectual Property Policy", summary: "Who owns what, and how to report infringement." },
  { slug: "cookies", title: "Cookie Policy", summary: "The cookies and browser storage Codaq uses." },
];

export { TERMS_VERSION } from "./legal-version";

export function loadLegal(slug: string): string {
  return fs.readFileSync(path.join(process.cwd(), "content", "legal", `${slug}.md`), "utf8");
}
