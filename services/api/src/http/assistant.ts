/**
 * Support assistant API.
 *   POST /assistant/chat     public. Signed-in callers (Bearer id token) get answers about their account.
 *   POST /assistant/handoff  signed in. Turns the conversation into a support request when the
 *                            customer's plan includes human support for this topic.
 */
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { contactMessage, formatUsd, humanSupportAllowed, PLANS, supportConfirmation, type PlanId } from "@codaq/core";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { z } from "zod";
import { answer, latestVerdict, type AccountFacts } from "../lib/assistant.js";
import { env } from "../lib/env.js";
import { clientIp, handler, HttpError, json, parseBody } from "../lib/http.js";
import { getProfile } from "../lib/ledger.js";
import { notifyStaff } from "../lib/notify.js";
import { DAY, hit, HOUR, MINUTE } from "../lib/rate.js";
import { getSubscription } from "../lib/subscriptions.js";
import { createTicket } from "../lib/support.js";
import { emailLinks, sendEmail } from "../lib/email.js";
import { platformConfig } from "../lib/platform-config.js";

const Turn = z.object({ role: z.enum(["user", "assistant"]), text: z.string().trim().min(1).max(2000) });
const Chat = z.object({
  sessionId: z.string().regex(/^[\w-]{8,64}$/),
  turns: z.array(Turn).min(1).max(20),
  /** Where on the website the customer opened Help, so answers can say "on this page". */
  page: z.object({ path: z.string().max(200), title: z.string().max(200).optional() }).optional(),
});
const Handoff = z.object({ sessionId: z.string().regex(/^[\w-]{8,64}$/), topic: z.enum(["billing", "account", "login", "building", "other"]), turns: z.array(Turn).min(1).max(20) });

const CONTACT_TOPICS = {
  sales: "Sales and plans",
  support: "Help with my account or a build",
  billing: "Billing and refunds",
  partnership: "Partnerships and press",
  privacy: "Privacy and my data",
  security: "Security",
  legal: "Legal, copyright or abuse",
  other: "Something else",
} as const;
const Contact = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.email().max(254),
  company: z.string().trim().max(120).optional(),
  topic: z.enum(Object.keys(CONTACT_TOPICS) as [keyof typeof CONTACT_TOPICS, ...(keyof typeof CONTACT_TOPICS)[]]),
  subject: z.string().trim().min(4).max(140),
  message: z.string().trim().min(10).max(5000),
  /** Hidden field people never see; bots fill it in. */
  website: z.string().max(200).optional(),
});

let verifier: ReturnType<typeof CognitoJwtVerifier.create<{ userPoolId: string; tokenUse: "id"; clientId: string }>> | null = null;

/** The signed-in customer, if the request carries a valid token (the route itself is public). */
async function signedIn(event: APIGatewayProxyEventV2): Promise<string | null> {
  const auth = event.headers.authorization ?? "";
  if (!auth.startsWith("Bearer ")) return null;
  verifier ??= CognitoJwtVerifier.create({ userPoolId: env.userPoolId, tokenUse: "id", clientId: env.userPoolClientId });
  const claims = await verifier.verify(auth.slice(7)).catch(() => null);
  return claims?.sub ?? null;
}

async function accountFacts(sub: string): Promise<AccountFacts | null> {
  const p = await getProfile(sub);
  if (!p) return null;
  const s = await getSubscription(sub).catch(() => null);
  const subscription = s
    ? `${PLANS[s.plan].name} (${s.interval}ly), ${s.status.replace("_", " ")}${s.cancelAtPeriodEnd ? ", ends" : ", renews"} ${s.currentPeriodEnd.slice(0, 10)}${s.card ? `, card ${s.card.brand} •••• ${s.card.last4}` : ", no card saved"}${s.failedAttempts ? `, ${s.failedAttempts} failed payment attempt(s)` : ""}`
    : undefined;
  return { sub, email: p.email, customerId: p.customerId, plan: p.plan as PlanId, status: p.status, balanceUsd: formatUsd(p.balanceMicro), subscription };
}

export const main = handler(async (event: APIGatewayProxyEventV2) => {
  const ip = clientIp(event);
  switch (event.routeKey) {
    case "POST /assistant/chat": {
      if ((await hit("ASSIST_IP", ip, MINUTE)) > 15 || (await hit("ASSIST_IP_DAY", ip, DAY)) > 200) {
        throw new HttpError(429, "RATE_LIMITED", "You're sending messages too quickly. Wait a moment and try again.");
      }
      // Across everyone: a bot rotating addresses can't burn the day's assistant budget in minutes.
      if ((await hit("ASSIST_ALL", "all", MINUTE)) > 300) throw new HttpError(429, "RATE_LIMITED", "The assistant is very busy right now. Try again in a minute.");
      const body = parseBody(event, Chat);
      const sub = await signedIn(event);
      const account = sub ? await accountFacts(sub) : null;
      return json(200, await answer({ sessionId: body.sessionId, turns: body.turns, account, ip, page: body.page }));
    }

    case "POST /assistant/handoff": {
      const sub = await signedIn(event);
      if (!sub) throw new HttpError(401, "SIGN_IN_REQUIRED", "Sign in so we can look at your account.");
      const body = parseBody(event, Handoff);
      const p = await getProfile(sub);
      if (!p) throw new HttpError(404, "PROFILE_NOT_FOUND");
      const billing = body.topic === "billing";
      if (!humanSupportAllowed(p.plan as PlanId, billing ? "billing" : "other")) {
        throw new HttpError(403, "PLAN_REQUIRED", "Help from our team is included in the paid plans. The assistant can help with most things, or upgrade on Plans & credits.");
      }
      // Only what the assistant itself judged to need the team (stored server-side) becomes a request.
      const verdict = await latestVerdict(body.sessionId);
      if (!verdict?.needsHuman || (verdict.sub && verdict.sub !== sub)) {
        throw new HttpError(409, "ASSISTANT_CAN_HELP", "This is something I can help with right here. Tell me a bit more and let's fix it together.");
      }
      if ((await hit("ASSIST_HANDOFF", sub, DAY)) > 5) throw new HttpError(429, "TOO_MANY", "You've already contacted the team several times today. We'll reply on the Support page.");
      const transcript = body.turns.map((t) => `${t.role === "user" ? "Customer" : "Assistant"}: ${t.text}`).join("\n\n");
      const firstQuestion = body.turns.find((t) => t.role === "user")?.text ?? "Help request";
      const summary = verdict.summary || firstQuestion;
      const subject = (summary.split("\n")[0] ?? firstQuestion).replace(/^[-•*\s]+/, "").slice(0, 100);
      const ticket = await createTicket({
        sub,
        email: p.email,
        name: p.name,
        subject,
        body: `Passed on by the support assistant (it couldn't solve this).\n\nSummary:\n${summary}\n\n--- Conversation ---\n${transcript}`.slice(0, 8000),
        category: billing ? "billing" : body.topic === "login" || body.topic === "account" ? "account" : "other",
        priority: "normal",
        context: `assistant session ${body.sessionId}`,
      });
      // The customer gets the ticket number by email straight away.
      const sent = await sendEmail({ to: p.email, category: "support", content: supportConfirmation({ ticketId: ticket.ref, subject, summary }, emailLinks()), idempotencyKey: `ticket-confirm-${ticket.id}` }).catch((e) => {
        console.warn("handoff confirmation email failed", (e as Error).message);
        return { sent: false };
      });
      await notifyStaff(`Codaq support: assistant hand-off (#${ticket.ref})`, `${p.email} (${p.plan}) needs the team. Topic: ${body.topic}.\n\n${summary}`);
      return json(201, { ticket: { id: ticket.id, ref: ticket.ref }, emailed: sent.sent });
    }

    // Contact form on the website: lands in the staff support inbox and is emailed to the team.
    case "POST /contact": {
      if ((await hit("CONTACT_IP", ip, HOUR)) > 5) throw new HttpError(429, "RATE_LIMITED", "You've sent several messages already. Please try again later.");
      const body = parseBody(event, Contact);
      if (body.website) return json(201, { ok: true }); // bot: accept quietly, store nothing
      const sub = await signedIn(event);
      const topic = CONTACT_TOPICS[body.topic];
      const lines = [`From: ${body.name} <${body.email}>`, body.company ? `Company: ${body.company}` : "", `Topic: ${topic}`, sub ? `Signed in as account ${sub}` : "Not signed in", "", body.message].filter((l, i) => l || i > 3);
      const ticket = await createTicket({
        sub: sub ?? `visitor:${body.email.toLowerCase()}`,
        email: body.email.toLowerCase(),
        name: body.name,
        subject: `[Contact] ${body.subject}`.slice(0, 140),
        body: lines.join("\n").slice(0, 8000),
        category: body.topic === "billing" ? "billing" : body.topic === "support" ? "account" : "other",
        priority: body.topic === "security" ? "high" : "normal",
        context: `contact form, ip ${ip}`,
      });
      const { contactEmail } = await platformConfig();
      await sendEmail({
        to: contactEmail,
        category: "support",
        content: contactMessage({ ref: ticket.ref, name: body.name, email: body.email, company: body.company, topic, subject: body.subject, message: body.message, signedIn: Boolean(sub) }, emailLinks()),
        idempotencyKey: `contact-${ticket.id}`,
      }).catch((e) => console.warn("contact email failed", (e as Error).message));
      // The address isn't verified, so the confirmation carries no text the visitor typed (no relay
      // for phishing) and is capped platform-wide per day.
      let emailed = false;
      if ((await hit("CONTACT_CONFIRM_ALL", "all", DAY)) <= 300) {
        const r = await sendEmail({ to: body.email.toLowerCase(), category: "support", content: supportConfirmation({ ticketId: ticket.ref, subject: "Your message to Codaq" }, emailLinks()), idempotencyKey: `ticket-confirm-${ticket.id}` }).catch((e) => {
          console.warn("contact confirmation email failed", (e as Error).message);
          return { sent: false };
        });
        emailed = r.sent;
      }
      await notifyStaff(`Codaq contact (#${ticket.ref}): ${body.subject}`, `${lines.join("\n")}\n\nReply to ${body.email}. Ticket #${ticket.ref} is in the console's support inbox.`);
      return json(201, { ok: true, ref: ticket.ref, emailed });
    }

    default:
      throw new HttpError(404, "NOT_FOUND");
  }
});
