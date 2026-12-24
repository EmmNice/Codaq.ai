/** Build Board test data shared by the web and mobile screen checks: a finished build and a running one. */
// ── A build, as the server saves it ──────────────────────────────────────────────────────────
export let T0 = Date.UTC(2026, 9, 29, 10, 0, 0);
export const at = (s: number) => new Date(T0 + s * 1000).toISOString();
let n = 0;
const ev = (e: Record<string, unknown>) => ({ kind: "event", id: String(e.id), event: { run_id: "g1", status: "done", timestamp: at(n++ * 7), ...e } });
const steps = (s: [string, string, string][]) => s.map(([id, title, status]) => ({ id, title, status }));
export const LONG = "Built Pictura, a private photo gallery where people sign in with Google and browse a curated set of photos, with filters by category and a full-screen viewer that works with the keyboard and on phones.";
export function finishedTimeline() {
  n = 0;
  T0 = Date.UTC(2026, 9, 29, 10, 0, 0);
  return [
    ev({ id: "plan", type: "plan", title: "Plan", details: { steps: steps([["p1", "Set up sign-in with Google", "done"], ["p2", "Photo gallery with categories", "done"], ["p3", "Full-screen photo viewer", "done"], ["p4", "Check on desktop and mobile", "done"]]), editedBy: "user" } }),
    ev({ id: "n1", type: "thinking", step_id: "p1", title: "Adding the Google sign-in page first." }),
    ev({ id: "t-1", type: "file_edit", step_id: "p1", title: "Wrote LoginPage.jsx", details: { path: "src/pages/LoginPage.jsx", created: true, added: 64, removed: 0, code: "export default function LoginPage() {\n  return <main>…</main>;\n}" } }),
    ev({ id: "t-2", type: "file_edit", step_id: "p1", title: "Edited App.jsx", details: { path: "src/App.jsx", added: 12, removed: 3, diff: "--- a/src/App.jsx\n+++ b/src/App.jsx\n@@\n-  return <h1>Hi</h1>;\n+  return <Routes>…</Routes>;" } }),
    ev({ id: "t-3", type: "command", step_id: "p1", title: "Checked the build", details: { text: "The app builds with no errors." } }),
    ev({ id: "c-step-g1-p1", type: "checkpoint", step_id: "p1", title: "Checkpoint after: Set up sign-in with Google", details: { checkpointId: "step-g1-p1", files: 14 } }),
    ev({ id: "t-4", type: "file_edit", step_id: "p2", title: "Wrote GalleryPage.jsx", details: { path: "src/pages/GalleryPage.jsx", created: true, added: 120, removed: 0 } }),
    ev({ id: "x1", type: "error", step_id: "p2", status: "failed", title: "Build check found problems: src/pages/GalleryPage.jsx: Unexpected token (65:35). Retrying (1/3)", details: { attempt: 1, maxAttempts: 3, problems: ["src/pages/GalleryPage.jsx: Unexpected token (65:35)"] } }),
    ev({ id: "t-5", type: "file_edit", step_id: "p2", title: "Edited GalleryPage.jsx", details: { path: "src/pages/GalleryPage.jsx", added: 1, removed: 1 } }),
    ev({ id: "t-6", type: "browser_test", step_id: "p2", title: "Tested in a browser (mobile)", details: { viewport: "mobile", text: "Nature City Food People" } }),
    ev({ id: "a-r1", type: "approval_request", step_id: "p2", status: "done", title: "Use a paid service: Unsplash+", details: { approval: { requestId: "r1", kind: "paid-service", detail: "Unsplash+ bills you per use once the app runs with your key.", decision: "approved" } } }),
    ev({ id: "c-step-g1-p2", type: "checkpoint", step_id: "p2", title: "Checkpoint after: Photo gallery with categories", details: { checkpointId: "step-g1-p2", files: 16 } }),
    ev({ id: "t-7", type: "file_edit", step_id: "p3", title: "Wrote Lightbox.jsx", details: { path: "src/components/Lightbox.jsx", created: true, added: 88, removed: 0 } }),
    ev({ id: "t-8", type: "browser_test", step_id: "p3", title: "Tested in a browser", details: { viewport: "desktop" } }),
    ev({ id: "t-9", type: "browser_test", step_id: "p4", title: "Tested in a browser (mobile)", details: { viewport: "mobile" } }),
    ev({ id: "t-10", type: "api_test", step_id: "p4", title: "Called GET /api/photos", details: { request: "GET /api/photos", httpStatus: 200 } }),
    ev({
      id: "summary",
      type: "summary",
      title: "Build finished",
      details: {
        summary: {
          built: [LONG, "**Login page**: Google sign-in, with a demo button until you add your Google client ID.", "**Gallery**: 16 photos in four categories."],
          tested: [{ name: "Checked the build", ok: true }, { name: "Tested in a browser (mobile)", ok: true }, { name: "Tested in a browser", ok: true }, { name: "Called GET /api/photos", ok: true }],
          manual: ["Sign in with a real Google account after adding VITE_GOOGLE_CLIENT_ID under Environment variables."],
          limitations: ["Photos are a fixed set; uploading your own isn't built yet."],
        },
      },
    }),
  ];
}
export function liveTimeline() {
  n = 0;
  T0 = Date.now() - 95_000; // a build that started a minute and a half ago
  return [
    ev({ id: "plan", type: "plan", status: "running", title: "Plan", details: { steps: steps([["p1", "Set up sign-in with Google", "done"], ["p2", "Add Stripe payments for the Pro plan", "running"], ["p3", "Check on desktop and mobile", "pending"]]), editedBy: "agent" } }),
    ev({ id: "t-1", type: "file_edit", step_id: "p1", title: "Wrote LoginPage.jsx", details: { path: "src/pages/LoginPage.jsx", created: true, added: 64, removed: 0 } }),
    ev({ id: "c-step-g1-p1", type: "checkpoint", step_id: "p1", title: "Checkpoint after: Set up sign-in with Google", details: { checkpointId: "step-g1-p1", files: 14 } }),
    ev({ id: "n2", type: "thinking", step_id: "p2", title: "Adding a Subscribe button that opens Stripe Checkout." }),
    ev({ id: "t-2", type: "file_edit", step_id: "p2", title: "Edited Pricing.jsx", details: { path: "src/pages/Pricing.jsx", added: 18, removed: 2, diff: "@@\n-<p>$10</p>\n+<button>Subscribe</button>" } }),
    ev({ id: "a-r9", type: "approval_request", step_id: "p2", status: "awaiting_approval", title: "Add payments (stripe)", details: { approval: { requestId: "r9", kind: "payments", detail: "Codaq wants to add to server/package.json. The app would take real money from its users.", expiresAt: new Date(Date.now() + 120_000).toISOString() } } }),
    ev({ id: "t-3", type: "command", step_id: "p2", status: "running", title: "Running npm install stripe", timestamp: new Date(Date.now() - 4_000).toISOString() }),
  ];
}

export const files = { "index.html": '<div id="root"></div>', "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);\n', "src/App.jsx": "export default function App() { return <h1>Hi</h1>; }\n" };
export const me = {
  sub: "u1", email: "ada@example.com", name: "Ada", plan: "SCALE", status: "ACTIVE", balanceMicro: 5_000_000, periodCreditsMicro: 80_000_000, promptCount: 3,
  models: [{ id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", description: "Balanced", available: true }], modes: [], onboardedAt: "2026-10-01T00:00:00Z",
  notificationPrefs: { productEmails: true, agentRunEmail: true, recapEmail: true },
  limits: { agent: true, extraWorkspaces: 20, membersPerWorkspace: 5, removeBadge: true, parallelTasks: 4, boost: true },
  capabilities: { buildBoard: true },
};
export const project = { projectId: "p1", name: "Pictura", version: 3, fileCount: 3, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-28T00:00:00Z", role: "owner" };
export const gen = (id: string, prompt: string, version: number, timeline: unknown[]) => ({ generationId: id, prompt, message: "Built Pictura.", files: ["src/App.jsx"], created: [], plan: [], timeline, mode: "agent", model: "claude-sonnet-4-6", chargedMicro: 1_200_000, latencyMs: 245_000, version, createdAt: at(0), intent: "build", checks: { build: { status: "passed", errors: [], warnings: 0 } } });

