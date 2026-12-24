/**
 * Up-to-date library notes, added to an agent task only when the request or project needs them
 * (the way v0 injects current SDK knowledge): the version Codaq's preview runs and the usage that
 * works with it. Models otherwise write from older training data (old majors, renamed APIs).
 */
interface Note {
  /** When the request or the project's code mentions any of these. */
  when: RegExp;
  text: string;
}

const NOTES: Note[] = [
  {
    when: /\b(chart|graph|analytics|dashboard|stats|metrics|recharts)\b/i,
    text: 'recharts ^2.15: import { ResponsiveContainer, LineChart, Line, BarChart, Bar, AreaChart, Area, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from "recharts". Always wrap a chart in <ResponsiveContainer width="100%" height={280}> inside a parent with a set height.',
  },
  {
    when: /\b(page|pages|route|routing|navigation|nav|multi[- ]?page|article|detail|react-router)\b/i,
    text: 'react-router-dom ^6.30: <HashRouter><Routes><Route path="/" element={<Home/>}/><Route path="/article/:id" element={<Article/>}/></Routes></HashRouter>; useNavigate(), useParams(), <Link to>. Every <Route> inside <Routes>. No v7 data APIs (no loaders/actions) and no BrowserRouter.',
  },
  {
    when: /\b(form|sign ?up|register|checkout|booking|contact|validation|react-hook-form|zod)\b/i,
    text: 'Forms: react-hook-form ^7.91 (useForm, register, handleSubmit, formState.errors) with zod ^4.6 + @hookform/resolvers ^6 (zodResolver; zod 3 has a High advisory and blocks publishing) for validation. Show the error under each field and a clear success state after submit.',
  },
  {
    when: /\b(date|calendar|schedule|booking|appointment|event|deadline|date-fns|dayjs)\b/i,
    text: 'Dates: date-fns ^4.1 (format, addDays, isSameDay, parseISO, formatDistanceToNow). Sample data uses dates around today (the task note gives today\'s date).',
  },
  {
    when: /\b(animat|motion|transition|parallax|framer)\w*/i,
    text: 'framer-motion ^11.15: import { motion, AnimatePresence } from "framer-motion"; keep motion subtle (opacity/translate, 0.2-0.4s), respect prefers-reduced-motion with useReducedMotion().',
  },
  {
    when: /\b(map|location|store locator|directions|leaflet)\b/i,
    text: 'Maps: react-leaflet ^4.2 with leaflet ^1.9 (import "leaflet/dist/leaflet.css"); OpenStreetMap tiles "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" with attribution. Give the map container a fixed height.',
  },
  {
    when: /\b(markdown|blog|article body|rich text|react-markdown)\b/i,
    text: 'Markdown: react-markdown ^9 (<ReactMarkdown>{text}</ReactMarkdown>) with remark-gfm ^4 for tables/lists. Never dangerouslySetInnerHTML.',
  },
  {
    when: /\b(toast|notification|snackbar|sonner)\b/i,
    text: 'Toasts: sonner ^1.7 (<Toaster richColors /> once in App, then toast.success("Saved")).',
  },
  {
    when: /\b(icon|icons|lucide)\b|lucide-react/i,
    text: "Icons: lucide-react 0.460 (the preview's version). Use common names (Search, Menu, X, ChevronRight, ShoppingCart, User, Heart, Star, Bell, Calendar, MapPin, Phone, Mail, Newspaper, Zap). Brand logos (TikTok, WhatsApp, Discord) don't exist: use a generic icon or an inline SVG.",
  },
  {
    when: /\b(state|cart|store|global state|zustand)\b/i,
    text: 'Shared state: React context or zustand ^5 (import { create } from "zustand"; const useCart = create((set) => ({ items: [], add: (i) => set((s) => ({ items: [...s.items, i] })) })). Persist with localStorage when it should survive a reload.',
  },
  {
    when: /\b(pay|payment|checkout|subscription|bachs|stripe|paystack)\b/i,
    text: "Payments: use Codaq's tested payments module (add_module payments, Bachs hosted checkout). Never take card details in the app, never trust an amount from the browser, and confirm the payment on the server.",
  },
];

/** The notes this task needs, as one block (empty when none apply). */
export function libraryNotes(prompt: string, files: Record<string, string> = {}): string {
  const code = Object.entries(files)
    .filter(([p]) => /\.(jsx?|tsx?)$|package\.json$/.test(p))
    .map(([, c]) => c)
    .join("\n")
    .slice(0, 200_000);
  const picked = NOTES.filter((n) => n.when.test(prompt) || n.when.test(code)).slice(0, 6);
  if (!picked.length) return "";
  return `[Codaq library notes: current versions and usage that work in the preview]\n${picked.map((n) => `- ${n.text}`).join("\n")}`;
}
