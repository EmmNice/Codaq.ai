/**
 * What the support assistant knows about Codaq out of the box. Plan, model and limit facts are
 * generated from the same constants the platform enforces, so the answers can't drift from the
 * product. Staff add or correct knowledge in the console (Knowledge base); those articles are
 * merged with these at answer time and win when they cover the same topic.
 */
import { MODES, PLAN_MODES } from "./modes.js";
import { byokAllowed } from "./byok.js";
import { ACCOUNT_DELETION_GRACE_DAYS } from "./keys.js";
import { CAPABILITIES, NOT_YET_AVAILABLE } from "./capabilities.js";
import { defaultPlanModels, PLAN_ORDER, PLAN_LIMITS, type PlanModels } from "./entitlements.js";
import { MODELS } from "./models.js";
import { FREE_SIGNUP_CREDIT, PAYG_TOPUP, PLANS, plansWith, YEARLY_DISCOUNT, type PlanId, type PlanPrices } from "./plans.js";
import { RUNNER_LIMITS } from "./runner.js";
import { RENEWAL_RETRY_HOURS } from "./subscriptions.js";

export interface KnowledgeArticle {
  id: string;
  title: string;
  body: string;
  tags: string[];
  /** "builtin" articles come from the code; "staff" ones from the console. */
  source: "builtin" | "staff";
}

const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(micro % 1_000_000 ? 2 : 0)}`;

/** Who gets a human (live chat, and the assistant passing on what it can't solve): every paid plan. Free has the assistant. */
export const HUMAN_SUPPORT: Record<PlanId, "none" | "billing" | "all"> = { FREE: "none", PAYG: "all", PRO: "all", SCALE: "all", TEAM: "all" };

export function humanSupportAllowed(plan: PlanId, topic: "billing" | "other"): boolean {
  const level = HUMAN_SUPPORT[plan] ?? "none";
  return level === "all" || (level === "billing" && topic === "billing");
}

function plansArticle(planModels: PlanModels, planPrices?: PlanPrices | null): string {
  const plans = plansWith(planPrices);
  return PLAN_ORDER.map((id) => {
    const p = plans[id];
    const l = PLAN_LIMITS[id];
    const models = planModels[id].map((m) => MODELS[m]?.label ?? m).join(", ") || "none";
    return [
      id === "PAYG"
        ? `${p.name}: extra credit for customers who have had a paid plan; $${PAYG_TOPUP.minUsd} to $${PAYG_TOPUP.maxUsd} at a time.`
        : `${p.name}: ${p.priceMicro ? `${usd(p.priceMicro)}/month, or yearly at ${Math.round(YEARLY_DISCOUNT * 100)}% off` : "free, no card needed"}.`,
      `  Credit: ${id === "PAYG" ? "what you buy; it never expires" : p.recurring ? `${usd(p.creditsMicro)} of AI credit every month (unused plan credit does not roll over)` : `${usd(FREE_SIGNUP_CREDIT)} once, when the email is verified`}.`,
      `  AI models: ${models}.`,
      `  The Codaq agent (builds and edits apps): ${l.agent ? "yes" : "no, chat only"}.`,
      `  AI modes: ${PLAN_MODES[id].length ? `Auto plus ${PLAN_MODES[id].map((m) => MODES[m].label).join(", ")}` : "Auto only (called Free)"}.`,
      `  Your own API keys (BYOK): ${byokAllowed(id) ? "yes" : "no"}.`,
      `  Extra workspaces: ${l.extraWorkspaces}. Admins and developers per workspace: ${l.membersPerWorkspace || "none"}${l.membersPerWorkspace ? " (viewers free)" : ""}. Tasks at once: ${l.parallelTasks}.`,
      `  "Made with Codaq" badge on published apps: ${l.removeBadge ? "can be removed" : "always shown"}. Console running time: ${RUNNER_LIMITS.dailyMinutes[id]} min/day.`,
      `  Human support: ${HUMAN_SUPPORT[id] === "all" ? "yes, for anything" : HUMAN_SUPPORT[id] === "billing" ? "billing questions only" : "no (the assistant helps)"}.`,
    ].join("\n");
  }).join("\n");
}

export function builtinKnowledge(planModels: PlanModels = defaultPlanModels(), planPrices?: PlanPrices | null): KnowledgeArticle[] {
  const a = (id: string, title: string, tags: string[], body: string): KnowledgeArticle => ({ id: `builtin:${id}`, title, body: body.trim(), tags, source: "builtin" });
  return [
    a("about", "What Codaq is", ["about", "start"], `
Codaq builds web apps from a description. You describe the app; the Codaq agent plans it, writes the code, runs it in a sandbox, checks it in a real browser and shows it live in the editor. You can edit any file yourself, restore earlier versions, publish to a public URL, deploy to Vercel/Netlify/Railway, or download the source as a ZIP. The code is yours.`),
    a("plans", "Plans, prices and what each includes", ["plans", "pricing", "billing", "models", "upgrade"], plansArticle(planModels, planPrices)),
    a("models", "Auto and the AI modes", ["models", "ai", "auto", "mode", "fast", "max"], `
The picker next to the prompt box has Auto and three AI modes.
- Auto (the default): Codaq picks the best model for each task. It never uses the Max models. On Free it's called "Free" and builds with GPT-OSS 120B and a smaller step budget.
- Codaq Fast: quickest and cheapest, for small edits and simple pages. Costs less than Auto.
- Codaq Pro: balanced; costs the same as Auto.
- Codaq Max: strongest models with deeper reasoning and more steps, for complex apps and hard bugs. Costs more.
Plans: Free has Auto only; Plus and Pay as you go have Auto and Fast; Scale has Auto, Fast and Pro; Team has all three, including Max (and the Opus models). The server refuses a mode the plan doesn't include. Never quote internal multipliers; just say Fast costs less and Max more. Newer models (Claude 5.5, GPT-6) are used automatically once available.`),
    a("byok", "Using your own API key (BYOK)", ["byok", "own key", "api key", "openai", "anthropic", "gemini", "openrouter", "bring your own"], `
Paid plans (Plus, Scale, Team, Pay as you go) can add their own OpenAI, Anthropic, Google Gemini or OpenRouter key in Settings → API integration, then choose it under "Your API keys" in the prompt box picker. Requests on their key use no Codaq AI credit; the provider bills them. Workspace time, Console runs and databases are still charged from Codaq credit. On a customer key, Codaq doesn't run its own AI extras (design review, generated images, logo kit).
- Codaq checks a key with the provider before saving it; wrong, revoked or out-of-credit keys aren't saved.
- If the key runs out of credit or is revoked mid-task, the chat says so with a "Use Codaq's models and try again" button, and the key's card in Settings shows the problem.
- To stop using it: choose Auto or a mode in the picker, or turn the key off (or delete it) in Settings → API integration; a selected key that's turned off switches back to Auto.
- Keys are encrypted (AES-256) with keys held in a separate key service, never shown again and never sent to the browser.
Free accounts can't add keys.`),
    a("notifications", "Notifications, recap emails and exports", ["notification", "email", "recap", "sound", "bell", "export", "download all"], `
Settings → Notifications: Agent sound (chime when the agent needs you), Browser notification (when it finishes or needs you in another tab), and emails: Product emails (main switch), Agent run complete, and Recap of recent work (every Sunday 09:00 UTC, AI-written from your week's activity). Security, sign-in and billing emails always send. The bell in the sidebar lists finished tasks, export links and recaps.
Export all apps: Settings → Data & privacy → Export apps → Start export. Codaq emails a download link (also in notifications) that works for 7 days while signed in. Secrets aren't included.`),
    a("credits", "How credits are charged", ["credits", "billing", "balance", "cost"], `
Every AI request is charged from your credit by the tokens it uses (plus sandbox and build-container time for agent tasks). The editor shows the cost live. A task needs at least $0.10 of credit to start; if credit runs out mid-task Codaq stops and keeps the finished files. See your balance and history under Settings → Usage & billing, or on the Plans & credits page.`),
    a("billing", "Payments, renewal, cancelling and cards", ["billing", "payment", "card", "cancel", "refund", "renewal", "subscription"], `
Paid plans are paid by card on a secure checkout page. Codaq never sees or stores the card number; the card is saved securely and the plan renews automatically at the end of each month or year.
- Cancel: Plans & credits → Cancel renewal. The plan stays active until the period ends, then ends. You can choose Keep my plan before then.
- Remove card: Plans & credits → Remove card. Renewal stops at the period end.
- Failed renewal: we try again after ${RENEWAL_RETRY_HOURS.map((h) => `${h / 24} day${h > 24 ? "s" : ""}`).join(", ")}; after the last failed try the plan ends.
- A plan can be paid only once per period. If the month's credit runs out, buy Pay as you go credit on Plans & credits, or switch to a bigger plan.
- Switching plans starts a new period on the new plan; this period's unused plan credit comes along until the next renewal.
- Codaq never cancels a plan for you. Only you can cancel (or remove the card), or our team does it when you ask in writing.
- Closing your account does NOT cancel the plan by itself: the close dialog has a "Cancel my plan's renewal too" box. If it wasn't ticked, the plan keeps renewing until you or support cancel it.
- Refunds are handled by a person on request (billing questions go to a person on Plus, Scale, Team and Pay as you go).
Never name payment providers, suppliers or internal settings; just say "our payment provider" or "secure checkout" if needed.`),
    a("payg", "Pay as you go credit", ["payg", "pay as you go", "top up", "top-up", "buy credit", "more credit", "credit ran out", "ran out"], `
Pay as you go is extra credit for customers who have, or have had, a paid plan (Plus, Scale or Team). Free accounts that never had a paid plan can't buy it; they choose a plan.
- Use it when this month's plan credit runs out before the plan renews, or to keep building after the plan has ended. A plan can't be paid twice in one period, so Pay as you go is how you get more credit mid-month (or switch to a bigger plan).
- Buy it on Plans & credits → Pay as you go: from $${PAYG_TOPUP.minUsd} to $${PAYG_TOPUP.maxUsd} per purchase. You get the dollar amount as credit and it never expires.
- Plan credit is used first; bought credit is kept when the plan renews or ends.
- After a plan ends, an account with bought credit stays on Pay as you go with the agent and the Plus models.
- Payment is one-off (card, bank transfer or other methods); nothing renews.`),
    a("login", "Can't log in", ["login", "sign in", "password", "account", "locked", "reset"], `
- Forgot password: on the log-in page choose "Forgot password?", enter your email, then the 6-digit code we email you and a new password.
- Code not arriving: check spam/promotions, wait a minute, and use "Resend code". Codes expire after a short time; request a new one.
- Email not verified: sign in or sign up again with the same email; we send a new verification code.
- Two-factor code rejected: make sure your phone's clock is set automatically, and use the current code from your authenticator app.
- "Account paused" or "closed": accounts can be paused for unusual activity or closed by request. A closed account can be restored within ${ACCOUNT_DELETION_GRACE_DAYS} days by emailing support from the account's email.
- One email can have only one Codaq account.`),
    a("signup", "Creating an account", ["signup", "register", "verify", "free credit"], `
Sign up with an email and password (Google, GitHub and other sign-in options are being added). We email a 6-digit code to verify the address. Each email gets the ${usd(FREE_SIGNUP_CREDIT)} free credit once, even if the account is deleted and created again. If you closed an account with the same email in the last ${ACCOUNT_DELETION_GRACE_DAYS} days, creating a new one permanently deletes the old one.`),
    a("delete", "Closing or deleting an account", ["delete", "close", "account", "restore", "data"], `
Settings → Data & privacy → Delete account. You're signed out everywhere and published apps go offline. A paid plan is not cancelled by closing the account; tick "Cancel my plan's renewal too" in the dialog, or cancel on Plans & credits first. Everything is permanently deleted after ${ACCOUNT_DELETION_GRACE_DAYS} days; until then support can restore it. You can download your projects as ZIPs first.`),
    a("profile", "Name, username, email and profile settings", ["username", "name", "profile", "handle", "email", "change email", "settings"], `
Settings → Profile: change your first and last name and your username. The username is your unique handle, shown as @username; it must be 3 to 30 lower-case letters, numbers, - or _, starting and ending with a letter or number, and the field says whether it's available. Your email is your sign-in and can't be changed; to use another email, create a new account with it. Settings → Appearance sets Light, Dark or System for the app on this device.`),
    a("customer-id", "Your customer ID", ["customer id", "account id", "support"], `
Every account has a customer ID like cdq_7Kp4N9xQ2mR8, shown in Settings → Profile. It never changes. Quote it when you contact support.`),
    a("build", "Building and changing apps", ["build", "agent", "change", "fix", "error", "preview"], `
Every plan, Free included, has the building agent (Free builds with GPT-OSS 120B and a smaller budget). Describe what you want in the chat. The agent shows a plan, writes files, runs the app and checks it in a browser before reporting done. Ask for changes the same way. If the preview shows an error, use "Fix with AI" (it stops after 5 attempts at the same error). Every change makes a version; use Restore to go back. You can message the agent while it works to steer it. "Ask first" mode makes it ask before sensitive steps; "Autonomous" lets it carry on.
What Codaq can build and run:
${CAPABILITIES.map((c) => `- ${c.stack}: preview ${c.preview ? "yes" : "no"}, run in Console ${c.run ? "yes" : "no"}, deploy: ${c.deploy}`).join("\n")}
Not available yet: ${NOT_YET_AVAILABLE.filter((n) => !n.startsWith("a managed database")).join("; ")}.`),
    a("keys", "API keys and secrets for your app", ["keys", "token", "secret", "environment", "env", "api key"], `
Never paste API keys or passwords into the chat. When the agent needs one (for example a payment or email provider key) it shows a secure box: enter the value there. It's stored encrypted with the project's environment variables; the AI never sees it. You can also set variables in the project's Deploy panel. Codaq passes them to Console runs and to Vercel/Netlify/Railway deploys.`),
    a("database", "Databases", ["database", "postgres", "data", "storage"], `
When an app needs to store data, the agent can give the project its own managed PostgreSQL-compatible database. Connection details are set as environment variables automatically. Databases are billed by use from your credit. Deleting a project deletes its database.`),
    a("publish", "Publishing and the badge", ["publish", "hosting", "url", "badge", "domain"], `
Publish puts the app on a public Codaq URL with HTTPS; publish again to update it. Free plan apps show a small "Made with Codaq" badge (also visible in the editor preview); on paid plans you can hide it per project (project settings), then publish again. Unpublish takes it offline (Tools → Publishing). Free accounts can publish up to 3 apps.
Custom domains (paid plans): publish first, then Tools → Domains in the project, enter the domain (e.g. app.yourbusiness.com) and add the DNS records it shows at your domain provider. DNS can take up to a few hours. If the Domains tab says domains aren't available yet, deploy to Vercel or Netlify to use your own domain.`),
    a("deploy", "Deploying to Vercel, Netlify or Railway", ["deploy", "vercel", "netlify", "railway", "token", "integration"], `
Connect a provider under Integrations with an API token:
- Vercel: Account Settings → Tokens. Personal or team-scoped tokens both work.
- Netlify: User settings → Applications → Personal access tokens.
- Railway: Account Settings → Tokens. Use an account token ("No workspace") or a workspace token. Project tokens don't work.
Then use Deploy in the project. Codaq creates the project, sets the environment variables and deploys (Railway: you connect the Git repo once).`),
    a("workspaces", "Workspaces and collaborators", ["workspace", "team", "invite", "collaborator", "share"], `
Paid plans can create extra workspaces to group projects (Workspaces, in the More menu). On Scale (5 seats) and Team (25 seats) you can invite people by email with a role:
- Admin: manages the team, publishing, deploys, domains, secret keys and settings. Can't delete.
- Developer: edits code, uses the AI agent, runs and tests, pushes to GitHub.
- Viewer (free, doesn't use a seat): opens projects, the preview and history; can't change anything.
Everyone uses their own credit for AI work; nobody sees anyone else's billing. Only the owner deletes projects or the workspace and makes Admins. Invitations last 7 days and only work for the email they were sent to (sign in with that email). If the owner's plan drops below Scale, members lose access until it's back.`),
    a("import", "GitHub, GitLab and importing code", ["import", "github", "gitlab", "zip", "pull request", "push", "repository", "repo"], `
Connect GitHub or GitLab by signing in (Import → Connect GitHub/GitLab); on GitHub you choose which repositories Codaq can use ("Choose repositories"). No pasted tokens. In a new empty project, "Work on a GitHub or GitLab repository" in the chat links a repository. The agent pushes its checked changes to its own branch (codaq/<project>), never main, and opens or updates one pull request (merge request on GitLab); it asks first unless autonomous mode is on. The editor shows the repo, a PR link and a Push button. Nothing is merged without the customer. You can also import from a ZIP. Dependencies and secrets (.env) are skipped.`),
    a("support", "Getting help from a person", ["support", "human", "contact", "ticket", "bug", "live chat", "person", "agent"], `
The assistant answers questions on every plan and solves most problems straight away.
- Live chat with our team: paid plans (Plus, Pay as you go, Scale, Team), in the app under Help & support. It isn't available from this assistant or the website.
- When the assistant can't solve something that needs our team (a refund or disputed charge, a payment that didn't apply, a bug that's still there after the usual fixes, a locked or closed account, a security problem), it collects the details and passes a summary to the team for paid plans; you get an email with the request number.
- Free plan: the assistant helps; bug reports are welcome from everyone (Help & support → Report a bug).`),
    ...TROUBLESHOOTING.map((t) => a(t.id, t.title, t.tags, t.body)),
  ];
}

/**
 * Step-by-step fixes the assistant uses for common problems before it ever passes anything to the
 * team. Each says what to try, in order, and when it really needs a person.
 */
const TROUBLESHOOTING: { id: string; title: string; tags: string[]; body: string }[] = [
  {
    id: "fix-preview",
    title: "Fix: the preview is blank, broken or shows an error",
    tags: ["preview", "blank", "white screen", "error", "broken", "not working", "crash", "red"],
    body: `1. If the preview lists an error, press "Fix with AI" (it tries up to 5 times on the same error).
2. Reload the preview (the circular arrow above it).
3. Ask the agent plainly: "The page is blank, find out why and fix it."
4. If a recent change broke it, open a task's "more" under the reply, or the History, and Restore the version before it.
5. Packages that need Node.js don't run in the preview; ask the agent for a browser-friendly alternative. Backend code runs in the Console tab, not the preview.
Needs our team only if it's still broken after these steps on a project that worked before.`,
  },
  {
    id: "fix-agent",
    title: "Fix: the agent stopped, is stuck, or didn't do what I asked",
    tags: ["agent", "stuck", "stopped", "slow", "loop", "didn't build", "not building", "continue"],
    body: `- It stopped before finishing: it hit its credit budget, time or step limit. Your files so far are saved; send "continue" or a smaller next step.
- "The same step failed 5 times": describe the problem in more detail or pick a stronger mode (Codaq Pro or Max, if your plan has them).
- It answered but didn't build: say exactly what to build or change ("add a contact form to the home page"). Plan mode only plans; press "Build this plan" or turn Plan off.
- "Another generation is still running": wait, or press Stop on the other task; plans allow a fixed number of tasks at once.
- "Codaq is at capacity right now": try again in a few minutes; nothing was charged.
- You can type while it works to steer it, or press Stop.`,
  },
  {
    id: "fix-credits",
    title: "Fix: out of credits, or credits used faster than expected",
    tags: ["out of credits", "no credit", "balance", "charged", "expensive", "cost", "credits gone", "used up"],
    body: `- A task needs at least $0.10 to start. See the balance and every charge in Settings → Usage & billing (each reply's "more" also shows its cost).
- Bigger apps, stronger modes and long runs cost more. Codaq Fast costs least; Auto picks per task.
- Out of plan credit mid-month: buy Pay as you go credit on Plans & credits (paid plans), or switch to a bigger plan.
- Free credit is given once and doesn't refill.
Needs our team only if a specific charge looks wrong (name the task and date) or credit you paid for didn't arrive.`,
  },
  {
    id: "fix-payment",
    title: "Fix: payment failed, plan didn't change after paying",
    tags: ["payment", "paid", "card declined", "plan didn't change", "upgrade failed", "renewal failed", "receipt"],
    body: `1. Wait a few minutes and reload Plans & credits: payment confirmations can be delayed.
2. Card declined: check the card details and limit, or try another card or payment method on the checkout page.
3. Renewal failed: Codaq retries automatically; update the card on Plans & credits before the last retry.
Needs our team if the money left your account but the plan or credit still isn't there after 15 minutes. Ask for the payment reference from the receipt email and the date.`,
  },
  {
    id: "fix-publish",
    title: "Fix: publishing failed or the live app looks wrong",
    tags: ["publish", "published", "live", "failed to publish", "security", "blocked", "url", "update"],
    body: `- "Renders a blank page… wasn't published": fix it in the preview first, then publish.
- Blocked by the security check: press the button to fix the security problems (free), then publish again.
- "Free accounts can publish up to 3 apps": unpublish one or upgrade.
- The live app shows an old version: press Publish (or Republish) again; changes aren't live until you do. Then refresh the page.
- Take it offline: Tools → Publishing → Unpublish.`,
  },
  {
    id: "fix-github",
    title: "Fix: GitHub or GitLab import or push problems",
    tags: ["github", "gitlab", "import", "repository", "push", "pull request", "private repo", "repo not found"],
    body: `- A repository doesn't appear: on GitHub, use "Choose repositories" and give Codaq access to it, then refresh.
- Private repositories need GitHub/GitLab connected (Import → Connect).
- Pushing: Codaq pushes to its own branch and opens a pull request; it never changes main. Merge it on GitHub when you're happy.
- Imports skip dependencies (node_modules) and .env files; add secrets in the project's keys instead.`,
  },
  {
    id: "fix-invite",
    title: "Fix: workspace invitation not received or not working",
    tags: ["invite", "invitation", "workspace", "collaborator", "shared project", "can't see", "access"],
    body: `- The invitation email can take a few minutes; check spam. The owner or an Admin can also copy the invite link from the workspace page and send it directly.
- The link only works for the email it was sent to: sign in with that email.
- Invitations expire after 7 days; ask for a new one.
- A member can't see projects: the project must be in that workspace, and the owner must be on Scale or Team.
- Viewers can't edit or use the AI; ask the owner or an Admin for the Developer role.`,
  },
  {
    id: "fix-account",
    title: "Fix: sign-in, code and account problems",
    tags: ["can't sign in", "login", "code", "password", "locked out", "verification", "2fa", "two-factor"],
    body: `- Forgot password: "Forgot password?" on the log-in page, then the emailed code.
- Codes not arriving: wait a minute, check spam/promotions, press "Resend code", use the newest code.
- Two-factor codes rejected: set the phone clock to automatic and use the current code.
Needs our team for: a lost authenticator, a closed account to restore (within 14 days, from the account's email), or an account paused for unusual activity.`,
  },
  {
    id: "triage",
    title: "When the assistant passes something to the team",
    tags: ["human", "person", "escalate", "speak to someone", "talk to someone", "manager", "complaint", "refund"],
    body: `Simple questions and the common problems above are solved here, even when the customer asks for a person: try the fix first and ask if it worked.
Passed to the team (paid plans) only when it needs a person: a refund or disputed charge; money taken but the plan/credit missing; a bug still there after the usual fixes; data or work lost; a locked, paused or closed account; a security or abuse problem; anything the knowledge doesn't cover after one honest try.
Before passing it on, collect what the team needs: what happened, when, the project name (or payment reference/date for billing), what was already tried, and the error message if any. The summary goes to the team and the customer gets an email with the request number.`,
  },
];
