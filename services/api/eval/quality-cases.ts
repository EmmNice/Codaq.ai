/** Build-quality evaluation cases (shared by quality.test.ts and flow-rerun.ts). */
export interface QualityCase {
  id: string;
  category: "saas" | "ecommerce" | "fintech" | "services" | "content" | "fullstack";
  prompt: string;
  /** Earlier turns sent first, in the same chat (the real "short brief → yes go ahead" path). */
  before?: string[];
  /** Words that must be visible on the rendered page (case-insensitive; any of each group). */
  mustShow: string[][];
  model?: string;
  backendPath?: string;
  /** A real user flow to exercise a requested feature, and what must be visible afterwards. */
  flow?: { actions: ({ type: "clickText"; text: string; optional?: boolean } | { type: "wait"; ms: number })[]; expect: string; reject?: string };
}

/**
 * Real shopper path: go to the shop/collection, open the first product (a clickable card with a
 * price), pick a size, add to bag, open the bag. If the shop link isn't needed the first click is a
 * no-op on a page that already lists products.
 */
const CART_FLOW = {
  actions: [
    { type: "clickText" as const, text: "^\\s*(shop( all| now| the collection)?|collection|view all( pieces| products)?|new arrivals)\\s*(→)?\\s*$" },
    { type: "clickText" as const, text: "[$£€]\\s?\\d" },
    { type: "clickText" as const, text: "^\\s*(xs|s|m|l|uk ?\\d{1,2}|eu ?\\d{2}|us ?\\d{1,2}|\\d{1,2}(\\.5)?|small|medium|one size)\\s*$" },
    { type: "clickText" as const, text: "add to (cart|bag)" },
    { type: "wait" as const, ms: 900 }, // stores often open the drawer themselves on add — let it finish
    // Open the bag — but never a "close cart"/"continue shopping" control (that would undo it).
    { type: "clickText" as const, text: "^(?!.*\\b(close|continue|remove|clear)\\b).*\\b(cart|bag)\\b", optional: true },
    { type: "wait" as const, ms: 900 },
  ],
  // The cart must actually contain the item: a subtotal/checkout line AND no "empty" message.
  expect: "subtotal|checkout",
  reject: "(cart|bag) is empty|no items|cart \\(0\\)|bag \\(0\\)",
};
export { CART_FLOW };

export const QUALITY_CASES: QualityCase[] = [
  {
    id: "saas",
    category: "saas",
    prompt: "Build a marketing website for Northwind, an enterprise workflow-automation SaaS for operations teams. Include a hero, product features, customer logos, pricing tiers and a demo request form.",
    mustShow: [["northwind"], ["pricing", "plan"], ["demo"]],
    flow: { actions: [{ type: "clickText", text: "(request|book|get) (a )?demo|demo" }], expect: "email" },
  },
  {
    id: "fashion",
    category: "ecommerce",
    prompt: "Build an online store for Maison Ama, a luxury womenswear label. Show the new-season collection, a product grid with prices, a product detail view and a shopping cart.",
    mustShow: [["maison ama", "maison"], ["$", "€", "£"], ["cart", "bag"]],
    flow: CART_FLOW,
  },
  {
    id: "fashion-streetwear",
    category: "ecommerce",
    prompt: "Build an online store for Rove, a streetwear and sneaker brand for young skaters. Show drops, a product grid with prices, a product detail view and a shopping cart.",
    mustShow: [["rove"], ["$", "€", "£"], ["cart", "bag"]],
    flow: CART_FLOW,
  },
  {
    id: "fintech",
    category: "fintech",
    prompt: "Build a fintech dashboard for Ledgerly, a business-banking startup: account balances, cash-flow charts, recent transactions with filters, and a cards page.",
    mustShow: [["ledgerly"], ["balance"], ["transaction"]],
    flow: { actions: [{ type: "clickText", text: "^\\s*cards\\s*$|my cards|cards" }], expect: "card" },
  },
  {
    id: "services",
    category: "services",
    prompt: "Build a website for Hartwell & Co., a corporate law firm in London: practice areas, attorneys, notable case results, and a consultation booking form.",
    mustShow: [["hartwell"], ["practice"], ["consultation", "book"]],
    flow: { actions: [{ type: "clickText", text: "(book|schedule|request).{0,20}consultation|consultation|book" }], expect: "email" },
  },
  {
    id: "content",
    category: "content",
    prompt: "Build an online magazine called The Long Read covering technology and culture: a featured story, category sections, an article grid and a readable article page.",
    mustShow: [["long read"], ["technology", "tech"], ["culture"]],
    flow: { actions: [{ type: "clickText", text: "read (more|story|article)|min read" }], expect: "min read|minute|by " },
  },
  {
    id: "fullstack",
    category: "fullstack",
    prompt:
      "Build a full-stack team task manager called Taskforge: user sign-up and login with JWT, a Node.js Express API in server/ with SQLite persistence for projects and tasks, a GET /api/health endpoint, and a React frontend to create, assign and complete tasks.",
    mustShow: [["taskforge"], ["task"], ["sign", "log in", "login"]],
    flow: { actions: [{ type: "clickText", text: "sign up|create account|get started|register" }], expect: "password" },
    backendPath: "/api/health",
  },
  // How real users talk: a short brief, Codaq asks/offers, the user says "yes go ahead".
  {
    id: "followup-fashion",
    category: "ecommerce",
    before: ["I want to build a website for my fashion brand DEEVA. We sell premium womenswear."],
    prompt: "YES GO AHEAD",
    mustShow: [["deeva"], ["$", "€", "£", "shop", "collection"]],
    flow: CART_FLOW,
  },
  // Same brief, cheaper model: isolates what the model contributes vs the pipeline.
  {
    id: "fashion-sonnet",
    category: "ecommerce",
    prompt: "Build an online store for Maison Ama, a luxury womenswear label. Show the new-season collection, a product grid with prices, a product detail view and a shopping cart.",
    mustShow: [["maison ama", "maison"], ["$", "€", "£"], ["cart", "bag"]],
    model: "claude-sonnet-4-6",
  },
  {
    // Needs the "imageGeneration" capability (CodaqLab): the brief asks for original imagery the
    // stock library can't provide.
    id: "custom-imagery",
    category: "services",
    prompt: "Build a website for Ember & Oak, a wood-fired pizza restaurant in Lisbon with a tiled terracotta interior. I want original custom-made photos of our pizzas and dining room, not stock photos. Include a hero, the menu with prices, our story and table booking.",
    mustShow: [["ember"], ["€", "$"], ["book", "reserv"]],
    flow: { actions: [{ type: "clickText", text: "(book|reserve) (a )?table|book now|reserv" }], expect: "date|guests|time|party" },
  },
  {
    // Needs the "appDatabases" capability (CodaqLab): data must persist in the managed database.
    id: "fullstack-db",
    category: "fullstack",
    prompt: "Build a full-stack booking app for Harbor Physio, a physiotherapy clinic: a React frontend where patients pick a treatment and time slot and book, and a Node.js Express backend with GET /api/bookings and POST /api/bookings. Bookings must be saved in a real database so they survive restarts.",
    mustShow: [["harbor"], ["book"]],
    backendPath: "/api/bookings",
  },
  {
    // Needs the "logoKit" capability (CodaqLab).
    id: "brand-logo",
    category: "saas",
    prompt: "Build my company logo standard and a landing page that uses it. The company is Tidewell, a water-usage monitoring platform for farms. Calm, trustworthy, modern. Include features, pricing and a contact form.",
    mustShow: [["tidewell"], ["pricing", "plan"], ["contact", "message"]],
  },
  // Beyond websites: a playable game with its own art direction.
  {
    id: "game",
    category: "content",
    prompt: "Build a playable browser game called Comet Dash: a neon space runner where the player dodges asteroids with the arrow keys or by tapping on mobile, with a score, rising difficulty, a game-over screen and a high score saved in the browser.",
    mustShow: [["comet dash", "comet"], ["score"]],
    flow: { actions: [{ type: "clickText", text: "^\\s*(start|play|start game|play now|tap to (start|play))\\s*$|start|play" }, { type: "wait", ms: 1500 }], expect: "score" },
  },
  // An unusual, non-template art direction.
  {
    id: "brutalist-portfolio",
    category: "services",
    prompt: "Build a portfolio for Kofi Mensah, an architectural photographer in Accra. Dark, brutalist, editorial design: huge condensed type, a raw grid, black and off-white with one acid-green accent. Selected projects, an about section, and a contact form.",
    mustShow: [["kofi", "mensah"], ["project"], ["contact"]],
  },
  // A real interactive tool, not a page.
  {
    id: "kanban",
    category: "saas",
    prompt: "Build a kanban board app called Flowboard: columns for To do, In progress and Done, add and edit cards with a title, label colour and due date, move cards between columns by drag and drop (and with buttons on mobile), and keep everything saved in the browser.",
    mustShow: [["flowboard"], ["to do"], ["done"]],
    flow: { actions: [{ type: "clickText", text: "^\\s*\\+?\\s*(add (a )?(card|task)|new (card|task))\\s*$|add (a )?(card|task)|new (card|task)" }], expect: "title|due|label" },
  },
];
