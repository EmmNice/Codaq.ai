/**
 * Support assistant API.
 *   POST /assistant/chat     public. Signed-in callers (Bearer id token) get answers about their account.
 *   POST /assistant/handoff  signed in. Turns the conversation into a support request when the
 *                            customer's plan includes human support for this topic.
 */
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { formatUsd, humanSupportAllowed, PLANS, type PlanId } from "@codaq/core";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { z } from "zod";
import { answer, type AccountFacts } from "../lib/assistant.js";
import { env } from "../lib/env.js";
import { clientIp, handler, HttpError, json, parseBody } from "../lib/http.js";
import { getProfile } from "../lib/ledger.js";
import { notifyStaff } from "../lib/notify.js";
import { DAY, hit, MINUTE } from "../lib/rate.js";
import { getSubscription } from "../lib/subscriptions.js";
import { createTicket } from "../lib/support.js";

const Turn = z.object({ role: z.enum(["user", "assistant"]), text: z.string().trim().min(1).max(2000) });
const Chat = z.object({
  sessionId: z.string().regex(/^[\w-]{8,64}$/),
  turns: z.array(Turn).min(1).max(20),
  /** Where on the website the customer opened Help, so answers can say "on this page". */
  page: z.object({ path: z.string().max(200), title: z.string().max(200).optional() }).optional(),
});
const Handoff = z.object({ sessionId: z.string().regex(/^[\w-]{8,64}$/), topic: z.enum(["billing", "account", "login", "building", "other"]), turns: z.array(Turn).min(1).max(20) });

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
        throw new HttpError(403, "PLAN_REQUIRED", p.plan === "PRO" ? "On Pro, our team handles billing questions. For everything else the assistant can help, or upgrade to Scale." : "Human support is included on Scale and Team (and for billing on Pro).");
      }
      if ((await hit("ASSIST_HANDOFF", sub, DAY)) > 5) throw new HttpError(429, "TOO_MANY", "You've already contacted the team several times today. We'll reply on the Support page.");
      const transcript = body.turns.map((t) => `${t.role === "user" ? "Customer" : "Assistant"}: ${t.text}`).join("\n\n");
      const firstQuestion = body.turns.find((t) => t.role === "user")?.text ?? "Help request";
      const ticket = await createTicket({
        sub,
        email: p.email,
        name: p.name,
        subject: firstQuestion.slice(0, 100),
        body: `Passed on by the support assistant.\n\n${transcript}`.slice(0, 8000),
        category: billing ? "billing" : body.topic === "login" || body.topic === "account" ? "account" : "other",
        priority: "normal",
        context: `assistant session ${body.sessionId}`,
      });
      await notifyStaff(`Codaq support: assistant hand-off (#${ticket.ref})`, `${p.email} (${p.plan}) asked for a person. Topic: ${body.topic}.`);
      return json(201, { ticket: { id: ticket.id, ref: ticket.ref } });
    }

    default:
      throw new HttpError(404, "NOT_FOUND");
  }
});
