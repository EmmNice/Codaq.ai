/**
 * What Codaq can actually do with each kind of project, in one place.
 *
 * The agent's prompts are generated from this table, so the agent can never advertise
 * more than the platform delivers. When a capability ships (or is removed), change it
 * here and the prompts, the eval suite and the docs follow.
 *
 *   write    the agent can generate the project
 *   preview  it renders in the live browser preview inside the editor
 *   run      the Console can start it in an isolated container (backends)
 *   deploy   where it can go live today
 */
export interface StackCapability {
  stack: string;
  write: true;
  preview: boolean;
  run: boolean;
  deploy: string;
}

export const CAPABILITIES: StackCapability[] = [
  { stack: "React web apps (JavaScript/TypeScript, Tailwind, React Router v6)", write: true, preview: true, run: false, deploy: "Codaq hosting, Vercel, Netlify" },
  { stack: "Python APIs (FastAPI, Flask)", write: true, preview: false, run: true, deploy: "not yet — run it from the Console; Railway setup only" },
  { stack: "Node.js APIs (Express, Fastify, Koa, Hono)", write: true, preview: false, run: true, deploy: "Vercel (needs a build script); Railway setup only" },
  { stack: "Go APIs (net/http, Gin, Echo)", write: true, preview: false, run: true, deploy: "not yet — run it from the Console; Railway setup only" },
  { stack: "Next.js", write: true, preview: false, run: false, deploy: "Vercel (builds it there)" },
  { stack: "Django, Vue, Java/Kotlin, Rust", write: true, preview: false, run: false, deploy: "download only" },
];

/** Things users ask for that Codaq does not do yet. Kept honest and short. */
export const NOT_YET_AVAILABLE = [
  "a managed database (projects can include a schema and connect to the user's own database through environment variables)",
  "custom domains",
  "native mobile apps (React Native, Flutter, Swift/iOS, Kotlin/Android) — build a responsive web app that works on phones instead",
];

/** Plain-language capability block injected into the agent and chat prompts. */
export function capabilitySummary(opts: { managedDatabase?: boolean } = {}): string {
  const rows = CAPABILITIES.map(
    (c) =>
      `- ${c.stack}: write ✓ · live preview ${c.preview ? "✓" : "✗"} · run in Console ${c.run ? "✓" : "✗"} · deploy: ${c.deploy}`,
  );
  return [
    "What Codaq can do with each kind of project (do not promise more than this):",
    ...rows,
    ...(opts.managedDatabase ? ["Managed database: Codaq can give a project its own serverless PostgreSQL-compatible database, with credentials managed automatically."] : []),
    "Images and design: Codaq can generate original images (quick, pro or premium quality), edit them (remove the background, swap an object, sharpen and enlarge), design logos, and design professional graphics with real text as downloadable PNGs (social posts and stories, flyers, posters, banners, ads, thumbnails, business cards, invitations, menus). It also makes narrated motion videos, and pitch decks (16:9 slides in the project, keyboard navigation, saved as PDF, or as slide images) in the same brand as the website. These don't need an app: the user just asks.",
    `Not available yet: ${NOT_YET_AVAILABLE.filter((n) => !(opts.managedDatabase && n.startsWith("a managed database"))).join("; ")}.`,
  ].join("\n");
}
