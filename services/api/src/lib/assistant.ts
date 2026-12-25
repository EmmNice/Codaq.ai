/**
 * The support assistant (landing page and in-app Help). It answers from the knowledge base and,
 * for signed-in customers, a few facts about their own account. It never takes actions on an
 * account; it explains how. When a person is needed it says so, and the server decides whether
 * this customer's plan includes human support (Scale/Team: anything, Plus: billing).
 */
import { CONFIDENTIAL_SUPPLIERS } from "../agent/confidential.js";
import { type Message, type Tool } from "@aws-sdk/client-bedrock-runtime";
import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { computeChargeDetailed, getModel, humanSupportAllowed, keys, PLANS, type PlanId } from "@codaq/core";
import { bedrock } from "./bedrock.js";
import { ddb, newId, nowIso, today, ttlIn } from "./db.js";
import { env } from "./env.js";
import { relevantKnowledge } from "./knowledge.js";
import { addStats } from "./ledger.js";
import { platformConfig } from "./platform-config.js";
import { sharded } from "./shards.js";
import { converse as callModel } from "../llm/converse.js";

export interface AssistantTurn {
  role: "user" | "assistant";
  text: string;
}

export interface AccountFacts {
  sub: string;
  email: string;
  customerId?: string;
  plan: PlanId;
  status: string;
  balanceUsd: string;
  subscription?: string;
}

export type Topic = "billing" | "account" | "login" | "building" | "other";

export interface AssistantReply {
  reply: string;
  topic: Topic;
  /** True only when the issue really needs our team (the assistant couldn't solve it). Asking for a person isn't enough. */
  needsHuman: boolean;
  /** How serious it is: "simple" (answered/fixable here) or "needs_team". */
  severity: "simple" | "needs_team";
  /** For the team: what's wrong, what was tried, the details collected. Only with needs_team. */
  summary?: string;
  /** Whether this customer may hand it to a person (and why not, if not). */
  handoff: { available: boolean; reason?: string };
}

const RESPOND: Tool = {
  toolSpec: {
    name: "respond",
    description: "Send your reply to the customer.",
    inputSchema: {
      json: {
        type: "object",
        properties: {
          reply: { type: "string", description: "The answer to exactly what was asked, usually one to three sentences. Steps as a short list only when they asked how to do something." },
          topic: { type: "string", enum: ["billing", "account", "login", "building", "other"] },
          severity: {
            type: "string",
            enum: ["simple", "needs_team"],
            description:
              "simple: a question, how-to, or a common problem you can fix with the troubleshooting steps (even if they ask for a person). needs_team: ONLY when it truly needs our team (refund or disputed charge, money taken but plan/credit missing, a bug still there after the fixes, lost data, locked/paused/closed account, security or abuse) AND you have the details the team needs.",
          },
          summary: { type: "string", description: "Only with needs_team: a factual summary for our team in 2-5 short lines: the problem, when, project or payment reference, what was already tried, the exact error. No greeting." },
        },
        required: ["reply", "topic", "severity"],
      },
    },
  },
};

/** What the customer is looking at, in words (paths from apps/web/src/app). */
function describePage(path: string | undefined): string {
  if (!path) return "a page on the Codaq website";
  const p = path.replace(/\/+$/, "") || "/";
  const known: [RegExp, string][] = [
    [/^\/$/, "the Codaq home page (public landing page with the prompt box, examples and pricing)"],
    [/^\/docs$/, "the documentation home page"],
    [/^\/legal/, "the legal pages (terms and policies)"],
    [/^\/features/, "the Features page"],
    [/^\/platform/, "the Platform page"],
    [/^\/pricing/, "the Pricing page"],
    [/^\/contact/, "the Contact page (support, billing, privacy, security, abuse, copyright and legal email addresses)"],
    [/^\/docs\//, `the documentation article ${p}`],
    [/^\/login/, "the log-in page"],
    [/^\/signup/, "the sign-up page"],
    [/^\/forgot-password/, "the password reset page"],
    [/^\/home/, "Home in the app (the prompt box and recent projects)"],
    [/^\/workspace/, "a project in the editor (agent panel, Preview, Code and Console tabs, Publish)"],
    [/^\/projects/, "the Projects list"],
    [/^\/billing/, "Plans & credits (plans, pay-as-you-go credit, card and credit history)"],
    [/^\/settings/, "Settings"],
    [/^\/integrations/, "Integrations (GitHub, GitLab, Vercel, Netlify, Railway tokens)"],
    [/^\/import/, "the Import page"],
    [/^\/deployments/, "Deployments"],
    [/^\/workspaces/, "Workspaces"],
    [/^\/support/, "the Support page (support requests and bug reports)"],
    [/^\/onboarding/, "the welcome flow"],
  ];
  return known.find(([re]) => re.test(p))?.[1] ?? `the page ${p} on the Codaq website`;
}

function systemPrompt(knowledge: { title: string; body: string }[], account: AccountFacts | null, page?: { path: string; title?: string }): string {
  return `${CONFIDENTIAL_SUPPLIERS}

You are Codaq's support assistant. Codaq is an AI app builder. You are the Help chat built into Codaq's own website and app: the customer opened you from ${describePage(page?.path)}. You are part of Codaq; never tell people to "visit the Codaq website" or ask which product they mean. When you mention a place, say where it is (for example "Plans & credits, in the account menu at the bottom of the sidebar") and link docs by path, like /docs/billing/subscriptions.
Often no person is available, so you are the main support: answer fully from the knowledge below.

How to answer:
- Answer only from the knowledge below and the account facts. If the answer isn't there, say you don't know and suggest the next step; never guess prices, limits or features.
- Answer exactly the question asked, then stop. Usually one to three sentences. Don't add plans, prices, models, features or tips they didn't ask about, and don't end with "you can also…" or an offer of more help. If they want more, they'll ask.
  Example: "What is Codaq?" → "Codaq is an AI app builder: you describe the app you want and it writes the code, runs it and lets you publish it." Nothing about plans or credit.
- For yes/no questions, say yes or no and add at most one sentence on how or where.
- Never state something the knowledge doesn't say (for example, don't invent settings or say something can be changed when the knowledge doesn't say so).
- Plain words, like a helpful person on a support team. No filler, no "Great question". Use a short list only for steps they asked for.
- Never ask for passwords, card numbers, codes or API keys. If someone pastes one, tell them to change it.
- You can't change anything on an account. Explain where to do it ("Settings → Security"). Don't say you did something.
- Triage every message (the "severity" field):
  - Most things are simple: answer, or walk them through the matching "Fix:" steps in the knowledge, one or two steps at a time, then ask if it worked. Do this even when they ask for a person, a human, a manager or "support": say you can sort it out here and start helping. Small issues never go to the team.
  - Only when it truly needs our team (a refund or disputed charge; money taken but plan or credit missing; a bug still there after the fixes; lost data or work; a locked, paused or closed account; a security or abuse problem; or the knowledge has nothing after one honest try) does it go further.
  - Before choosing needs_team, collect what the team needs, asking one short question at a time: what happened, when, which project (or the payment reference and date for billing), what they already tried, and the exact error. When you have it, choose needs_team and write the summary.
  - With needs_team, tell them you'll pass it to the team with a summary and they'll get an email with the request number. Don't promise a reply time.
- You can't connect anyone to live chat. Live chat with our team is for paid plans in the app (Help & support); never offer it from here.
- A box under your reply lets them send it to the team (signed-out visitors leave their email there). Never tell someone who can't sign in to sign in first.
- Never name Codaq's suppliers or infrastructure (payment processor, cloud provider, hosting, databases) or internal settings, margins, markups or costs. Say "our payment provider" or "secure checkout" if it matters. Model names shown in the model picker are fine.
- Stay on Codaq topics. Politely decline anything else.

${account ? `Account facts (the signed-in customer):\n- Customer ID: ${account.customerId ?? "not assigned"}\n- Email: ${account.email}\n- Plan: ${PLANS[account.plan]?.name ?? account.plan}\n- Account status: ${account.status}\n- Credit balance: ${account.balanceUsd}\n${account.subscription ? `- Subscription: ${account.subscription}\n` : ""}` : "The visitor isn't signed in. For account-specific problems, ask them to sign in (or follow the log-in help if they can't)."}

Knowledge:
${knowledge.map((k) => `## ${k.title}\n${k.body}`).join("\n\n")}`;
}

/** Answers one message. Conversation history comes from the client (last few turns only). */
export async function answer(input: { sessionId: string; turns: AssistantTurn[]; account: AccountFacts | null; ip: string; page?: { path: string; title?: string } }): Promise<AssistantReply> {
  const config = await platformConfig();
  const spentToday = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.statsDay(today()), ProjectionExpression: "support_ai_raw_micro" }))).Item?.support_ai_raw_micro ?? 0;
  if (spentToday >= config.supportDailyCapUsd * 1_000_000) {
    return { reply: `I can't answer right now. Please email ${env.supportEmail} and we'll get back to you.`, topic: "other", needsHuman: false, severity: "simple", handoff: { available: false, reason: "busy" } };
  }
  const turns = input.turns.slice(-12);
  const question = turns.filter((t) => t.role === "user").slice(-3).map((t) => t.text).join(" ");
  const knowledge = await relevantKnowledge(question, config.planModels, undefined, config.planPrices);
  const model = getModel(config.supportModel);
  const messages: Message[] = turns.map((t) => ({ role: t.role, content: [{ text: t.text }] }));
  if (messages[0]?.role !== "user") messages.shift();

  const started = Date.now();
  const res = await callModel(
    {
      modelId: model.bedrockModelId,
      system: [{ text: systemPrompt(knowledge, input.account, input.page) }],
      messages,
      toolConfig: { tools: [RESPOND], toolChoice: { tool: { name: "respond" } } },
      inferenceConfig: { maxTokens: 600, temperature: 0.2 },
    },
    { purpose: "assistant" },
  );
  const use = res.output?.message?.content?.find((b) => "toolUse" in b && b.toolUse)?.toolUse;
  const out = (use?.input ?? {}) as { reply?: string; topic?: Topic; severity?: string; summary?: string };
  const text = res.output?.message?.content?.map((b) => ("text" in b ? (b.text ?? "") : "")).join("").trim();
  // The Help panel shows plain text, so Markdown emphasis would appear as asterisks.
  const reply = (out.reply ?? text ?? "").replace(/\*\*([^*]+)\*\*/g, "$1").trim() || `Sorry, I couldn't answer that. Please email ${env.supportEmail}.`;
  const topic: Topic = ["billing", "account", "login", "building", "other"].includes(String(out.topic)) ? (out.topic as Topic) : "other";
  // Only real problems go to the team; asking for a person on a simple question doesn't (tracked for stats).
  const lastUser = turns.filter((t) => t.role === "user").at(-1)?.text ?? "";
  const severity: AssistantReply["severity"] = out.severity === "needs_team" ? "needs_team" : "simple";
  const needsHuman = severity === "needs_team";
  const summary = needsHuman ? (out.summary ?? "").trim().slice(0, 1500) || undefined : undefined;
  const askedForPerson = asksForPerson(lastUser);

  const usage = res.usage ?? { inputTokens: 0, outputTokens: 0 };
  const cost = computeChargeDetailed({ inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 }, model.pricing);
  await addStats({ support_ai_requests: 1, support_ai_raw_micro: cost.rawCostMicro, [`model_${model.id}_support_count`]: 1, ...(needsHuman ? { support_ai_handoffs: 1 } : {}), ...(askedForPerson && !needsHuman ? { support_ai_person_handled: 1 } : {}) }).catch(() => undefined);

  const handoff = !needsHuman
    ? { available: false }
    : !input.account
      ? { available: false, reason: "sign_in" }
      : humanSupportAllowed(input.account.plan, topic === "billing" ? "billing" : "other")
        ? { available: true }
        : { available: false, reason: input.account.plan === "PRO" ? "pro_billing_only" : "plan" };

  // Kept 30 days so staff can see what people ask and improve the knowledge base.
  await ddb
    .send(
      new PutCommand({
        TableName: env.tableName,
        Item: {
          PK: `ASSIST#${input.sessionId}`,
          SK: `TURN#${nowIso()}#${newId().slice(0, 4)}`,
          type: "ASSIST_TURN",
          sessionId: input.sessionId,
          question: turns.at(-1)?.text.slice(0, 2000),
          reply: reply.slice(0, 4000),
          topic,
          needsHuman,
          severity,
          summary,
          askedForPerson,
          sub: input.account?.sub,
          plan: input.account?.plan ?? null,
          model: model.id,
          latencyMs: Date.now() - started,
          rawCostMicro: cost.rawCostMicro,
          GSI2PK: sharded(`ASSIST#${today()}`, input.sessionId),
          GSI2SK: `${nowIso()}#${input.sessionId}`,
          ttl: ttlIn(30 * 86400),
        },
      }),
    )
    .catch(() => undefined);

  return { reply, topic, needsHuman, severity, summary, handoff };
}

/**
 * The assistant's latest verdict for a session (stored server-side), so a client can't open a
 * team request for something the assistant judged simple.
 */
export async function latestVerdict(sessionId: string): Promise<{ needsHuman: boolean; summary?: string; topic?: Topic; sub?: string } | null> {
  const r = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :t)", ExpressionAttributeValues: { ":pk": `ASSIST#${sessionId}`, ":t": "TURN#" }, ScanIndexForward: false, Limit: 1 }));
  const i = r.Items?.[0];
  return i ? { needsHuman: Boolean(i.needsHuman), summary: i.summary, topic: i.topic, sub: i.sub } : null;
}

/** True when the customer directly asks for a person. "Agent" is left out because it's also our build agent. */
export function asksForPerson(text: string): boolean {
  return /\b(a human|real person|a person|someone from (codaq|support|your team)|support team|staff member)(?![\w-])/i.test(text);
}
