/**
 * What the support assistant knows about Codaq out of the box. Plan, model and limit facts are
 * generated from the same constants the platform enforces, so the answers can't drift from the
 * product. Staff add or correct knowledge in the console (Knowledge base); those articles are
 * merged with these at answer time and win when they cover the same topic.
 */
import { ACCOUNT_DELETION_GRACE_DAYS } from "./keys.js";
import { CAPABILITIES, NOT_YET_AVAILABLE } from "./capabilities.js";
import { defaultPlanModels, PLAN_ORDER, PLAN_LIMITS, type PlanModels } from "./entitlements.js";
import { DEFAULT_MARKUP_X, DEFAULT_PAYG_MARKUP_X } from "./billing.js";
import { MODELS } from "./models.js";
import { FREE_SIGNUP_CREDIT, PAYG_TOPUP, PLANS, YEARLY_DISCOUNT, type PlanId } from "./plans.js";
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

/** Who gets a human: Scale and Team for anything, Pro for billing only, Free never. */
export const HUMAN_SUPPORT: Record<PlanId, "none" | "billing" | "all"> = { FREE: "none", PAYG: "billing", PRO: "billing", SCALE: "all", TEAM: "all" };

export function humanSupportAllowed(plan: PlanId, topic: "billing" | "other"): boolean {
  const level = HUMAN_SUPPORT[plan] ?? "none";
  return level === "all" || (level === "billing" && topic === "billing");
}

function plansArticle(planModels: PlanModels): string {
  return PLAN_ORDER.map((id) => {
    const p = PLANS[id];
    const l = PLAN_LIMITS[id];
    const models = planModels[id].map((m) => MODELS[m]?.label ?? m).join(", ") || "none";
    return [
      id === "PAYG"
        ? `${p.name}: no monthly fee; buy credit from $${PAYG_TOPUP.minUsd} to $${PAYG_TOPUP.maxUsd} at a time. Usage costs about ${Math.round((DEFAULT_PAYG_MARKUP_X / DEFAULT_MARKUP_X - 1) * 100)}% more than on a monthly plan.`
        : `${p.name}: ${p.priceMicro ? `${usd(p.priceMicro)}/month, or yearly at ${Math.round(YEARLY_DISCOUNT * 100)}% off` : "free, no card needed"}.`,
      `  Credit: ${id === "PAYG" ? "what you buy; it never expires" : p.recurring ? `${usd(p.creditsMicro)} of AI credit every month (unused plan credit does not roll over)` : `${usd(FREE_SIGNUP_CREDIT)} once, when the email is verified`}.`,
      `  AI models: ${models}.`,
      `  The Codaq agent (builds and edits apps): ${l.agent ? "yes" : "no, chat only"}.`,
      `  Extra workspaces: ${l.extraWorkspaces}. Collaborators per workspace: ${l.membersPerWorkspace || "none"}. Tasks at once: ${l.parallelTasks}.`,
      `  "Made with Codaq" badge on published apps: ${l.removeBadge ? "can be removed" : "always shown"}. Console running time: ${RUNNER_LIMITS.dailyMinutes[id]} min/day.`,
      `  Human support: ${HUMAN_SUPPORT[id] === "all" ? "yes, for anything" : HUMAN_SUPPORT[id] === "billing" ? "billing questions only" : "no (the assistant helps)"}.`,
    ].join("\n");
  }).join("\n");
}

export function builtinKnowledge(planModels: PlanModels = defaultPlanModels()): KnowledgeArticle[] {
  const a = (id: string, title: string, tags: string[], body: string): KnowledgeArticle => ({ id: `builtin:${id}`, title, body: body.trim(), tags, source: "builtin" });
  return [
    a("about", "What Codaq is", ["about", "start"], `
Codaq builds web apps from a description. You describe the app; the Codaq agent plans it, writes the code, runs it in a sandbox, checks it in a real browser and shows it live in the editor. You can edit any file yourself, restore earlier versions, publish to a public URL, deploy to Vercel/Netlify/Railway, or download the source as a ZIP. The code is yours.`),
    a("plans", "Plans, prices and what each includes", ["plans", "pricing", "billing", "models", "upgrade"], plansArticle(planModels)),
    a("models", "AI models and Auto", ["models", "ai", "auto"], `
Auto (the default) picks a model for each request: lighter models for questions and small edits, stronger ones for full builds. You can pin a model in the model picker; models your plan doesn't include show a lock with the plan they need. Free accounts can chat but can't use the building agent. Newer models (Claude 5.5, GPT-6) are added to Scale and Team automatically once Amazon Bedrock makes them available to Codaq.`),
    a("credits", "How credits are charged", ["credits", "billing", "balance", "cost"], `
Every AI request is charged from your credit by the tokens it uses (plus sandbox and build-container time for agent tasks). The editor shows the cost live. A task needs at least $0.10 of credit to start; if credit runs out mid-task Codaq stops and keeps the finished files. See your balance and history under Settings → Usage & billing, or on the Plans & credits page.`),
    a("billing", "Payments, renewal, cancelling and cards", ["billing", "payment", "card", "cancel", "refund", "renewal", "subscription", "paystack"], `
Paid plans are paid by card through Paystack. The first payment happens on Paystack's secure page; Codaq saves the card (as a token from Paystack, never the card number) and renews automatically at the end of each month or year.
- Cancel: Plans & credits → Cancel renewal. The plan stays active until the period ends, then the account moves to Free. You can resume before then.
- Remove card: Plans & credits → Remove card. Renewal stops at the period end.
- Failed renewal: we retry after ${RENEWAL_RETRY_HOURS.map((h) => `${h / 24} day${h > 24 ? "s" : ""}`).join(", ")}; after the last failed try the plan ends and the account is on Free.
- Switching plans starts a new period on the new plan; this period's unused plan credit comes along until the next renewal.
- Codaq never cancels a plan for you. Only you can cancel (or remove the card), or our team does it when you ask in writing.
- Closing your account does NOT cancel the plan by itself: the close dialog has a "Cancel my plan's renewal too" box. If you closed the account and didn't tick it, the plan keeps renewing until you or support cancel it; ask support to cancel and, where appropriate, refund.
- Refunds are handled by a person (Pay as you go, Pro, Scale and Team can ask for billing help).`),
    a("payg", "Pay as you go credit", ["payg", "pay as you go", "top up", "top-up", "buy credit", "credit pack", "no subscription"], `
Pay as you go has no subscription: buy credit on Plans & credits (from $${PAYG_TOPUP.minUsd} to $${PAYG_TOPUP.maxUsd} per purchase, presets $${PAYG_TOPUP.presetsUsd.join(", $")}). You get the dollar amount as credit and it never expires.
- Buying credit on Free moves the account to Pay as you go, which includes the agent and the Pro models (Claude Sonnet 4.6 and Haiku 4.5).
- On Pay as you go the same work costs about ${Math.round((DEFAULT_PAYG_MARKUP_X / DEFAULT_MARKUP_X - 1) * 100)}% more credit than on a monthly plan. (Don't quote internal markups or AWS costs.)
- Subscribers can buy credit too. They keep their plan and plan pricing; bought credit is used after the monthly plan credit and is kept when the plan renews or ends.
- If a plan ends and bought credit is left, the account moves to Pay as you go with that credit.
- Payment is one-off on Paystack (card, bank or other methods); nothing renews and no card is saved.`),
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
Describe what you want in the chat. The agent shows a plan, writes files, runs the app and checks it in a browser before reporting done. Ask for changes the same way. If the preview shows an error, use "Fix with AI" (it stops after 5 attempts at the same error). Every change makes a version; use Restore to go back. You can message the agent while it works to steer it. "Ask first" mode makes it ask before sensitive steps; "Autonomous" lets it carry on.
What Codaq can build and run:
${CAPABILITIES.map((c) => `- ${c.stack}: preview ${c.preview ? "yes" : "no"}, run in Console ${c.run ? "yes" : "no"}, deploy: ${c.deploy}`).join("\n")}
Not available yet: ${NOT_YET_AVAILABLE.filter((n) => !n.startsWith("a managed database")).join("; ")}.`),
    a("keys", "API keys and secrets for your app", ["keys", "token", "secret", "environment", "env", "api key"], `
Never paste API keys or passwords into the chat. When the agent needs one (for example a payment or email provider key) it shows a secure box: enter the value there. It's stored encrypted with the project's environment variables; the AI never sees it. You can also set variables in the project's Deploy panel. Codaq passes them to Console runs and to Vercel/Netlify/Railway deploys.`),
    a("database", "Databases", ["database", "postgres", "data", "storage"], `
When an app needs to store data, the agent can give the project its own managed PostgreSQL-compatible database (Amazon Aurora DSQL). Connection details are set as environment variables automatically. Databases are billed by use from your credit. Deleting a project deletes its database.`),
    a("publish", "Publishing and the badge", ["publish", "hosting", "url", "badge", "domain"], `
Publish puts the app on a public Codaq URL with HTTPS; publish again to update it. Free plan apps show a small "Made with Codaq" badge; on paid plans you can hide it per project (project settings), then publish again. Custom domains aren't available yet.`),
    a("deploy", "Deploying to Vercel, Netlify or Railway", ["deploy", "vercel", "netlify", "railway", "token", "integration"], `
Connect a provider under Integrations with an API token:
- Vercel: Account Settings → Tokens. Personal or team-scoped tokens both work.
- Netlify: User settings → Applications → Personal access tokens.
- Railway: Account Settings → Tokens. Use an account token ("No workspace") or a workspace token. Project tokens don't work.
Then use Deploy in the project. Codaq creates the project, sets the environment variables and deploys (Railway: you connect the Git repo once).`),
    a("workspaces", "Workspaces and collaborators", ["workspace", "team", "invite", "collaborator", "share"], `
Pay as you go and every paid plan can create extra workspaces to group projects. On Scale and Team you can invite collaborators by email: they can open, edit and build the workspace's projects using their own credit. Only the owner can publish, deploy, change settings, delete or invite. Invitations only work for the email they were sent to.`),
    a("import", "Importing code", ["import", "github", "gitlab", "zip"], `
Import a project from GitHub, GitLab or a ZIP from the Import page. Dependencies and secrets (.env) are skipped. Pushing changes back to GitHub/GitLab isn't available yet; download a ZIP instead.`),
    a("support", "Getting help from a person", ["support", "human", "contact", "ticket", "bug"], `
The assistant answers questions for every plan. People on our team handle: everything for Scale and Team, billing questions for Pro. Free plan questions are handled by the assistant. Bug reports are welcome from everyone (Help & support → Report a bug) and go straight to the team.`),
  ];
}
