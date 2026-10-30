/**
 * Instant, deterministic fixes for the mistakes models make most often in a web app. They run
 * after the agent writes files and before every build check, with no model call, so a wrong icon
 * name or a forgotten dependency never costs a repair round or reaches the user as a blank page.
 *
 *  1. lucide-react icons that don't exist in the pinned version → the closest real icon
 *     (`import { Spider } …` → `import { Bug as Spider } …`), keeping the name the code uses
 *  2. relative imports that differ from a real file only by case or extension → the real path
 *  3. packages imported by the web app but missing from package.json → added (known versions)
 *  4. @tanstack/react-query hooks with no QueryClientProvider → the entry wraps <App />
 *
 * Every fix is reported in plain words, so the agent (and the steps list) can say what changed.
 */
import { LUCIDE_ICONS } from "./lucide-icons.js";

export type FileMap = Record<string, string>;

export interface AutofixResult {
  files: FileMap;
  changed: string[];
  notes: string[];
}

const ICONS = new Set(LUCIDE_ICONS);

/** Names models reach for that lucide doesn't have (brands, renamed icons), and what to use. */
const ICON_ALIASES: Record<string, string> = {
  Spider: "Bug",
  Spiderweb: "Network",
  Web: "Globe",
  Tiktok: "Music2",
  TikTok: "Music2",
  Whatsapp: "MessageCircle",
  WhatsApp: "MessageCircle",
  Discord: "MessagesSquare",
  Telegram: "Send",
  Pinterest: "Pin",
  Snapchat: "Ghost",
  Reddit: "MessageSquare",
  X: "X",
  XTwitter: "Twitter",
  Google: "Chrome",
  Apple: "Apple",
  Spotify: "Music",
  Paypal: "CreditCard",
  PayPal: "CreditCard",
  Stripe: "CreditCard",
  Visa: "CreditCard",
  Mastercard: "CreditCard",
  Naira: "Banknote",
  Cedi: "Banknote",
  Dollar: "DollarSign",
  Money: "Banknote",
  Cash: "Banknote",
  Cart: "ShoppingCart",
  Basket: "ShoppingBasket",
  Profile: "User",
  Account: "UserCircle",
  Avatar: "UserCircle",
  Logout: "LogOut",
  Login: "LogIn",
  SignOut: "LogOut",
  SignIn: "LogIn",
  Close: "X",
  Cross: "X",
  Hamburger: "Menu",
  Burger: "Menu",
  Gear: "Settings",
  Cog: "Settings",
  Trash2Icon: "Trash2",
  Delete: "Trash2",
  Remove: "Trash2",
  Add: "Plus",
  Edit: "Pencil",
  Write: "PenLine",
  Notification: "Bell",
  Notifications: "Bell",
  Alert: "AlertTriangle",
  Warning: "AlertTriangle",
  Info: "Info",
  Success: "CheckCircle",
  Done: "Check",
  Tick: "Check",
  Location: "MapPin",
  Pin: "MapPin",
  Phone: "Phone",
  Mobile: "Smartphone",
  Email: "Mail",
  Envelope: "Mail",
  Chat: "MessageCircle",
  Comment: "MessageSquare",
  Comments: "MessagesSquare",
  Like: "Heart",
  Love: "Heart",
  Favorite: "Heart",
  Favourite: "Heart",
  Rating: "Star",
  Calendar1: "Calendar",
  Date: "Calendar",
  Time: "Clock",
  Schedule: "CalendarClock",
  Dashboard: "LayoutDashboard",
  Analytics: "BarChart3",
  Graph: "LineChart",
  Stats: "BarChart3",
  Report: "FileBarChart",
  Document: "FileText",
  Doc: "FileText",
  Folder: "Folder",
  Upload: "Upload",
  Download: "Download",
  Share: "Share2",
  Link: "Link",
  External: "ExternalLink",
  Eye: "Eye",
  View: "Eye",
  Hide: "EyeOff",
  Lock: "Lock",
  Security: "Shield",
  Secure: "ShieldCheck",
  Verified: "BadgeCheck",
  Award: "Award",
  Trophy: "Trophy",
  Gift: "Gift",
  Fire: "Flame",
  Lightning: "Zap",
  Bolt: "Zap",
  Magic: "Sparkles",
  Ai: "Sparkles",
  Robot: "Bot",
  Code: "Code2",
  Terminal: "Terminal",
  Database: "Database",
  Server: "Server",
  Cloud: "Cloud",
  Wifi: "Wifi",
  Sun: "Sun",
  Moon: "Moon",
  Weather: "CloudSun",
  Food: "UtensilsCrossed",
  Restaurant: "UtensilsCrossed",
  Coffee: "Coffee",
  Car: "Car",
  Delivery: "Truck",
  Shipping: "Truck",
  Plane: "Plane",
  Hotel: "Hotel",
  Bed: "BedDouble",
  Health: "HeartPulse",
  Doctor: "Stethoscope",
  Hospital: "Hospital",
  School: "School",
  Education: "GraduationCap",
  Book: "BookOpen",
  News: "Newspaper",
  Article: "Newspaper",
  Camera: "Camera",
  Photo: "Image",
  Picture: "Image",
  Gallery: "Images",
  Video: "Video",
  Play: "Play",
  Music: "Music",
  Search: "Search",
  Filter: "Filter",
  Sort: "ArrowUpDown",
  ChevronDownIcon: "ChevronDown",
  Arrow: "ArrowRight",
  Back: "ArrowLeft",
  Next: "ChevronRight",
  Previous: "ChevronLeft",
  Prev: "ChevronLeft",
  Refresh: "RefreshCw",
  Reload: "RefreshCw",
  Sync: "RefreshCw",
  Spinner: "Loader2",
  Loading: "Loader2",
  Help: "HelpCircle",
  Question: "HelpCircle",
  Support: "LifeBuoy",
  Team: "Users",
  People: "Users",
  Group: "Users",
  Company: "Building2",
  Business: "Briefcase",
  Office: "Building",
  Shop: "Store",
  Store: "Store",
  Tag: "Tag",
  Price: "Tag",
  Discount: "Percent",
  Sale: "BadgePercent",
  Ticket: "Ticket",
  Wallet: "Wallet",
  Bank: "Landmark",
  Invoice: "Receipt",
  Receipt: "Receipt",
  Globe2: "Globe",
  World: "Globe",
  Language: "Languages",
  Flag: "Flag",
  Target: "Target",
  Rocket: "Rocket",
  Plant: "Sprout",
  Leaf: "Leaf",
  Tree: "TreePine",
  Pet: "PawPrint",
  Dog: "Dog",
  Cat: "Cat",
  Baby: "Baby",
  Fitness: "Dumbbell",
  Gym: "Dumbbell",
  Run: "Footprints",
  Game: "Gamepad2",
  Gaming: "Gamepad2",
  Puzzle: "Puzzle",
  Hero: "Shield",
  Superhero: "Shield",
  Mask: "Drama",
  Comic: "BookOpen",
  City: "Building2",
  Skyline: "Building2",
  Building3: "Building2",
};

const tokens = (name: string) =>
  name
    .replace(/Icon$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length]![b.length]!;
}

/** The real lucide icon closest to a name that doesn't exist. */
export function closestIcon(name: string): string {
  if (ICONS.has(name)) return name;
  const base = name.replace(/^Lucide/, "").replace(/Icon$/, "");
  if (ICONS.has(base)) return base;
  const alias = ICON_ALIASES[name] ?? ICON_ALIASES[base];
  if (alias && ICONS.has(alias)) return alias;
  // Shared words first ("ChartBarBig" → "BarChartBig"), then spelling.
  const want = tokens(base);
  let best = "Circle";
  let score = -Infinity;
  for (const icon of LUCIDE_ICONS) {
    const have = tokens(icon);
    const shared = want.filter((t) => have.includes(t)).length;
    if (!shared && editDistance(base.toLowerCase(), icon.toLowerCase()) > 2) continue;
    const s = shared * 10 - Math.abs(have.length - want.length) * 2 - editDistance(base.toLowerCase(), icon.toLowerCase()) * 0.5;
    if (s > score) {
      score = s;
      best = icon;
    }
  }
  return best;
}

const CODE = /\.(m?[jt]sx?)$/;
const isWebSource = (p: string) => CODE.test(p) && !p.startsWith("server/") && !p.includes("node_modules/") && !/\.(test|spec)\.[jt]sx?$/.test(p);

function fixLucide(path: string, code: string, notes: string[]): string {
  return code.replace(/import\s*\{([^}]*)\}\s*from\s*(["'])lucide-react\2/g, (whole, names: string) => {
    let changed = false;
    const next = names
      .split(",")
      .map((part) => {
        const m = /^\s*([A-Za-z_$][\w$]*)(\s+as\s+([A-Za-z_$][\w$]*))?\s*$/.exec(part);
        if (!m) return part;
        const [, imported, , local] = m;
        if (ICONS.has(imported!) || (imported!.endsWith("Icon") && ICONS.has(imported!.slice(0, -4))) || (imported!.startsWith("Lucide") && ICONS.has(imported!.slice(6)))) return part;
        const real = closestIcon(imported!);
        changed = true;
        notes.push(`${path}: icon "${imported}" doesn't exist in lucide-react, using "${real}"`);
        return ` ${real} as ${local ?? imported}`;
      })
      .join(",");
    return changed ? whole.replace(names, `${next} `) : whole;
  });
}

const RESOLVE_EXT = ["", ".jsx", ".js", ".tsx", ".ts", ".mjs", "/index.jsx", "/index.js", "/index.tsx", "/index.ts"];

function joinPath(from: string, spec: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const seg of spec.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== "." && seg) parts.push(seg);
  }
  return parts.join("/");
}

function relativeSpec(fromFile: string, toFile: string): string {
  const a = fromFile.split("/").slice(0, -1);
  const b = toFile.split("/");
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  const spec = [...Array(a.length - i).fill(".."), ...b.slice(i)].join("/");
  return spec.startsWith(".") ? spec : `./${spec}`;
}

function fixImportPaths(path: string, code: string, files: FileMap, lowerIndex: Map<string, string>, notes: string[]): string {
  return code.replace(/(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"']+)\2/g, (whole, lead: string, q: string, spec: string) => {
    if (/\.(css|svg|png|jpe?g|webp|gif|json)$/i.test(spec)) return whole;
    const target = joinPath(path, spec);
    if (RESOLVE_EXT.some((e) => `${target}${e}` in files)) return whole;
    // Same file with different letter case or extension ("./components/navbar" → Navbar.jsx).
    const stem = target.replace(/\.(m?[jt]sx?)$/, "").toLowerCase();
    const hit = RESOLVE_EXT.map((e) => lowerIndex.get(`${stem}${e}`)).find(Boolean) ?? lowerIndex.get(`${stem}.jsx`);
    if (!hit) return whole;
    const keepExt = /\.(m?[jt]sx?)$/.test(spec);
    let next = relativeSpec(path, hit);
    if (!keepExt) next = next.replace(/\.(m?[jt]sx?)$/, "").replace(/\/index$/, "");
    notes.push(`${path}: import "${spec}" pointed at no file, using "${next}"`);
    return `${lead}${q}${next}${q}`;
  });
}

/**
 * Current versions for packages the web app commonly imports without listing them. Each one must be
 * free of known High/Critical advisories (OSV), or every app that relies on it is blocked from
 * publishing by the security gate: checked 2026-10-28 (axios 1.7, zod 3, nanoid 5 were not).
 */
const KNOWN_VERSIONS: Record<string, string> = {
  react: "^18.3.1",
  "react-dom": "^18.3.1",
  "react-router-dom": "^6.30.6",
  "lucide-react": "^0.460.0",
  recharts: "^2.15.0",
  "framer-motion": "^11.15.0",
  clsx: "^2.1.1",
  "tailwind-merge": "^2.5.5",
  "date-fns": "^4.1.0",
  dayjs: "^1.11.13",
  zustand: "^5.0.2",
  "@tanstack/react-query": "^5.62.0",
  axios: "^1.21.0",
  uuid: "^11.1.1",
  nanoid: "^6.0.2",
  "react-hot-toast": "^2.4.1",
  sonner: "^1.7.1",
  "react-hook-form": "^7.91.0",
  zod: "^4.6.7",
  "@supabase/supabase-js": "^2.47.0",
  "chart.js": "^4.4.7",
  "react-chartjs-2": "^5.2.0",
  "canvas-confetti": "^1.9.3",
  "react-markdown": "^9.0.1",
  marked: "^15.0.4",
  dompurify: "^3.4.17",
  "qrcode.react": "^4.2.0",
  "@headlessui/react": "^2.2.0",
};

const pkgName = (spec: string) => (spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]!);

function fixDependencies(files: FileMap, notes: string[]): string | null {
  const used = new Set<string>();
  for (const [p, c] of Object.entries(files)) {
    if (!isWebSource(p)) continue;
    for (const m of c.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^"'.\/][^"']*)\1/g)) {
      const name = pkgName(m[2]!);
      if (!name.startsWith("node:") && !/^https?:/.test(name)) used.add(name);
    }
  }
  if (!used.size) return null;
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; [k: string]: unknown } = {};
  if (files["package.json"]) {
    try {
      pkg = JSON.parse(files["package.json"]);
    } catch {
      return null; // the build check reports invalid JSON
    }
  }
  const listed = { ...(pkg.devDependencies ?? {}), ...(pkg.dependencies ?? {}) };
  const missing = [...used].filter((n) => !(n in listed) && KNOWN_VERSIONS[n]);
  if (!missing.length) return null;
  pkg.dependencies = { ...(pkg.dependencies ?? {}), ...Object.fromEntries(missing.map((n) => [n, KNOWN_VERSIONS[n]!])) };
  if (!files["package.json"]) pkg = { name: "app", private: true, type: "module", ...pkg };
  notes.push(`package.json: added ${missing.join(", ")} (imported but not listed)`);
  return JSON.stringify(pkg, null, 2) + "\n";
}

const ENTRIES = ["src/main.jsx", "src/main.tsx", "src/index.jsx", "src/index.tsx", "src/main.js"];

function fixQueryProvider(files: FileMap, notes: string[]): [string, string] | null {
  const usesQuery = Object.entries(files).some(([p, c]) => isWebSource(p) && /from\s*["']@tanstack\/react-query["']/.test(c) && /\buse(Query|Mutation|InfiniteQuery|QueryClient)\b/.test(c));
  if (!usesQuery) return null;
  if (Object.values(files).some((c) => /QueryClientProvider/.test(c))) return null;
  const entry = ENTRIES.find((e) => e in files);
  if (!entry) return null;
  const code = files[entry]!;
  if (!/<App\s*\/>/.test(code)) return null;
  const next =
    `import { QueryClient, QueryClientProvider } from "@tanstack/react-query";\n` +
    code.replace(/<App\s*\/>/, "<QueryClientProvider client={codaqQueryClient}><App /></QueryClientProvider>").replace(/(\n|^)(?=(const|ReactDOM|createRoot|import\.meta|root))/, "\nconst codaqQueryClient = new QueryClient();\n");
  if (!next.includes("const codaqQueryClient")) return null;
  notes.push(`${entry}: wrapped the app in QueryClientProvider (react-query hooks need it)`);
  return [entry, next];
}

/** Runs every fix. Pure: returns the changed files only in `files` (merge them into the project). */
export function autofix(input: FileMap): AutofixResult {
  const notes: string[] = [];
  const out: FileMap = {};
  const lowerIndex = new Map(Object.keys(input).map((p) => [p.toLowerCase(), p] as const));
  for (const [path, code] of Object.entries(input)) {
    if (!isWebSource(path)) continue;
    let next = /lucide-react/.test(code) ? fixLucide(path, code, notes) : code;
    next = fixImportPaths(path, next, input, lowerIndex, notes);
    if (next !== code) out[path] = next;
  }
  const merged = { ...input, ...out };
  const pkg = fixDependencies(merged, notes);
  if (pkg) out["package.json"] = pkg;
  const provider = fixQueryProvider({ ...merged, ...(pkg ? { "package.json": pkg } : {}) }, notes);
  if (provider) out[provider[0]] = provider[1];
  return { files: out, changed: Object.keys(out), notes };
}
