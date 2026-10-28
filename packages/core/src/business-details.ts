/**
 * Business details (brand name, address, phone…) for generated websites: asked for, never invented.
 *
 * Before building a website for a business, the agent asks the user for these details with a short
 * countdown. Whatever the user doesn't give (they skip, or the countdown runs out) is filled with
 * the obvious placeholders below, so the build never stalls. All values live in ONE file in the
 * generated app, BUSINESS_FILE, which also lists which fields are still placeholders: the editor
 * shows a banner for those and lets the user replace them without asking the AI again.
 */

export const BUSINESS_FILE = "src/config/business.json";
/** Seconds the user has to answer before the build continues with placeholders. */
export const DETAILS_COUNTDOWN_SECONDS = 15;
/** Extra time (once) when the user starts typing in the form, so their answer isn't cut off. */
export const DETAILS_HOLD_SECONDS = 90;

export const BUSINESS_FIELDS = [
  { key: "brandName", label: "Business name", hint: "e.g. Ada's Bakery" },
  { key: "address", label: "Address", hint: "Street, city" },
  { key: "phone", label: "Phone number", hint: "e.g. +44 20 7946 0000" },
  { key: "email", label: "Email", hint: "e.g. hello@yourbakery.com" },
  { key: "hours", label: "Opening hours", hint: "e.g. Mon–Sat 8:00–18:00" },
] as const;
export type BusinessField = (typeof BUSINESS_FIELDS)[number]["key"];
export type BusinessDetails = Record<BusinessField, string>;
/** Asking is worth it only when one of these is missing; the others are filled quietly. */
export const KEY_BUSINESS_FIELDS: BusinessField[] = ["brandName", "address", "phone"];

/**
 * The temporary values used when the user gives none. Deliberately generic and visibly
 * placeholder (reserved 555-01xx number, example.com), so nobody mistakes them for real details.
 */
export const PLACEHOLDER_BUSINESS: BusinessDetails = {
  brandName: "Your Business Name",
  address: "123 Example Street, Your City",
  phone: "+1 (555) 010-0100",
  email: "hello@example.com",
  hours: "Mon–Sat 9:00–18:00",
};

export interface BusinessFile {
  details: BusinessDetails;
  /** Fields still holding PLACEHOLDER_BUSINESS values. */
  placeholders: BusinessField[];
}

const MAX_LEN: Record<BusinessField, number> = { brandName: 80, address: 200, phone: 40, email: 120, hours: 120 };
const isField = (k: string): k is BusinessField => BUSINESS_FIELDS.some((f) => f.key === k);

/** Trims, removes control characters and caps length; empty → undefined. */
export function cleanDetail(field: BusinessField, value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  // eslint-disable-next-line no-control-regex
  const v = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_LEN[field]);
  if (!v) return undefined;
  if (field === "phone" && !/^[+()\d][\d\s().+-]{4,}$/.test(v)) return undefined;
  if (field === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return undefined;
  return v;
}

export function cleanDetails(input: unknown): Partial<BusinessDetails> {
  const out: Partial<BusinessDetails> = {};
  if (!input || typeof input !== "object") return out;
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (!isField(k)) continue;
    const c = cleanDetail(k, v);
    if (c) out[k] = c;
  }
  return out;
}

const BUSINESS_WORDS =
  /\b(bakery|bakeries|cafe|café|coffee shop|restaurant|bistro|bar|pub|pizzeria|diner|food truck|catering|salon|barber|spa|nail|beauty|clinic|dentist|dental|doctor|pharmacy|vet|gym|fitness|yoga|studio|agency|consultancy|law firm|lawyer|attorney|accountant|plumber|plumbing|electrician|builder|construction|cleaning|laundry|hotel|guest ?house|b&b|bnb|resort|boutique|shop|store|florist|bookshop|butcher|grocer|market|church|school|academy|nursery|daycare|tutor|photographer|wedding|events?|real estate|realtor|estate agent|garage|mechanic|car wash|business|company|brand|firm)\b/i;
const SITE_WORDS = /\b(website|web ?site|site|landing page|home ?page|web page|online presence|page for)\b/i;

/** A build for a business's own website (where name, address and phone appear on the page). */
export function looksLikeBusinessSite(prompt: string): boolean {
  return BUSINESS_WORDS.test(prompt) && (SITE_WORDS.test(prompt) || /\b(build|make|create|design)\b/i.test(prompt));
}

/** Details the user already gave in the request itself (shown pre-filled, never asked again). */
export function detailsFromPrompt(prompt: string): Partial<BusinessDetails> {
  const out: Record<string, string> = {};
  const phone = prompt.match(/(?:\+\d{1,3}[\s.-]?)?(?:\(\d{1,4}\)[\s.-]?)?\d[\d\s.-]{6,}\d/);
  if (phone) out.phone = phone[0];
  const email = prompt.match(/[^\s@,;:<>()]+@[^\s@,;:<>()]+\.[a-z]{2,}/i);
  if (email) out.email = email[0];
  const quoted = prompt.match(/\b(?:called|named|brand(?:ed)?(?: name)?(?: is)?|name is)\s+["“']?([A-Z0-9][\w'’&.-]*(?:\s+[A-Z0-9&][\w'’&.-]*){0,5})["”']?/);
  const forName = prompt.match(/\bfor\s+((?:[A-Z][\w'’&.-]*\s?){1,5}?(?:Bakery|Cafe|Café|Coffee|Kitchen|Restaurant|Salon|Studio|Fabrics|Shop|Store|Boutique|Clinic|Gym|Spa|Bar|Grill|Hotel|Inn|Florist|Barbers?|Dental|Academy|Agency|Ltd|Limited|Inc|LLC|Co\.?)|[A-Z][\w]*['’]s(?:\s+[A-Z][\w'’&.-]*){1,3})\b/);
  const name = (quoted?.[1] ?? forName?.[1])?.trim();
  if (name) out.brandName = name;
  const address = prompt.match(/\b\d{1,5}[a-z]?\s+(?:[A-Z][\w'’.-]*\s+){1,4}(?:Street|St\.?|Road|Rd\.?|Avenue|Ave\.?|Lane|Ln\.?|Way|Close|Drive|Dr\.?|Crescent|Place|Square|Boulevard|Blvd\.?)(?:,\s*[A-Z][\w'’-]*(?:\s[A-Z][\w'’-]*){0,3})?/);
  if (address) out.address = address[0];
  return cleanDetails(out);
}

/** Fields worth asking for: the key fields the request didn't include. */
export function missingKeyDetails(known: Partial<BusinessDetails>): BusinessField[] {
  return KEY_BUSINESS_FIELDS.filter((f) => !known[f]);
}

/** The full details: the user's values, placeholders for the rest, and which ones are placeholders. */
export function withPlaceholders(given: Partial<BusinessDetails>): BusinessFile {
  const clean = cleanDetails(given);
  const details = { ...PLACEHOLDER_BUSINESS, ...clean } as BusinessDetails;
  const placeholders = BUSINESS_FIELDS.map((f) => f.key).filter((k) => !clean[k] || clean[k] === PLACEHOLDER_BUSINESS[k]);
  return { details, placeholders };
}

/** The generated app's single source of business details (imported by its components). */
export function businessFileContent(b: BusinessFile): string {
  return `${JSON.stringify({ ...b.details, placeholders: b.placeholders }, null, 2)}\n`;
}

/** Reads BUSINESS_FILE from a project (null when it has none or it isn't valid). */
export function readBusinessFile(files: Record<string, string>): BusinessFile | null {
  const raw = files[BUSINESS_FILE];
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Record<string, unknown>;
    const details = { ...PLACEHOLDER_BUSINESS } as BusinessDetails;
    for (const f of BUSINESS_FIELDS) if (typeof j[f.key] === "string") details[f.key] = String(j[f.key]).slice(0, MAX_LEN[f.key]);
    const placeholders = Array.isArray(j.placeholders) ? (j.placeholders as unknown[]).filter((p): p is BusinessField => typeof p === "string" && isField(p)) : [];
    return { details, placeholders: [...new Set(placeholders)] };
  } catch {
    return null;
  }
}

/** Updates the file with real values from the user; fields given are no longer placeholders. */
export function updateBusinessFile(files: Record<string, string>, given: Partial<BusinessDetails>): string {
  const current = readBusinessFile(files) ?? withPlaceholders({});
  const clean = cleanDetails(given);
  const details = { ...current.details, ...clean };
  const placeholders = current.placeholders.filter((p) => !clean[p]);
  return businessFileContent({ details, placeholders });
}

/** Instruction for the agent: use the file, never invent contact details. */
export function businessDetailsBrief(b: BusinessFile, importPath = "./config/business.json"): string {
  const ph = b.placeholders.length ? `\n- These fields are temporary placeholders the user will replace: ${b.placeholders.join(", ")}. Show them exactly as they are; don't make up "better" values.` : "";
  return `Business details (Codaq asked the user; they are in ${BUSINESS_FILE}, already written):
- Import that file (e.g. \`import business from "${importPath}"\`) and use business.brandName, business.address, business.phone, business.email and business.hours everywhere these appear (header, footer, contact section, map caption, page title). Don't copy the values into other files as text.
- Never invent any other business facts: no made-up addresses, phone numbers, emails, opening hours, founding years, staff names, awards, reviews or testimonials. Where the site needs them and they aren't given, use clearly generic wording.${ph}
- Don't delete or rename ${BUSINESS_FILE} or its "placeholders" list.`;
}
