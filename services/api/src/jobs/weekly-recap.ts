/**
 * Weekly recap (EventBridge, Sundays 09:00 UTC): for everyone who used Codaq in the past 7 days,
 * read their workspace activity, have a fast model (Claude Haiku 4.5) write a short, encouraging
 * summary with two next steps, and email it with SES. Also adds it to the notification center.
 *
 * Respects the "Recap of recent work" and "Product emails" switches. Idempotent per person per week
 * (a retry or a second run never sends twice). Large weeks continue in a fresh invocation.
 *
 * Manual run for one person (no email): invoke with { only: "<sub>", dryRun: true }.
 */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { computeCharge, getModel, mayEmail, weeklyRecap, type ActivityKind } from "@codaq/core";
import { activeUsers, activitySince, type ActivityItem } from "../lib/activity.js";
import { emailLinks, sendEmail } from "../lib/email.js";
import { addStats, getProfile } from "../lib/ledger.js";
import { notify } from "../lib/notifications.js";
import { flag } from "../llm/config.js";
import { converse as callModel } from "../llm/converse.js";

const MODEL = "claude-haiku-4-5" as const;
const lambda = new LambdaClient({});

export const SYSTEM_PROMPT = `You write Codaq's weekly recap email. Codaq is an AI app builder.
Summarize what the user built in their workspace this week in 3 concise, encouraging bullet points. Suggest 2 next steps or features they can prompt next week.
Rules:
- Only use facts from the activity below. Never invent projects, features or numbers.
- Each bullet is one short sentence (at most 20 words). Plain words, no hype, no emojis, no exclamation marks.
- Next steps are concrete prompts they could type into Codaq, tied to their projects.
- If there was little activity, keep it honest and short.
Reply with ONLY this JSON: {"highlights":["…","…","…"],"nextSteps":["…","…"]}`;

const LABEL: Record<ActivityKind, string> = {
  project_created: "Projects created",
  files_edited: "Editing sessions",
  agent_task: "Agent tasks",
  database_created: "Databases added",
  published: "Publishes",
  deployed: "Deploys",
  imported: "Repositories imported",
  pushed: "Pushes to Git",
};

/** The week's activity as compact text for the model, plus counts for the email. */
export function describeWeek(items: ActivityItem[]): { text: string; stats: [string, string][]; projects: string[] } {
  const counts = new Map<ActivityKind, number>();
  const byProject = new Map<string, { name: string; lines: string[] }>();
  for (const i of items) {
    counts.set(i.kind, (counts.get(i.kind) ?? 0) + 1);
    const key = i.projectId ?? "general";
    const p = byProject.get(key) ?? { name: i.projectName ?? "a project", lines: [] };
    if (i.projectName) p.name = i.projectName;
    const line =
      i.kind === "agent_task" ? `asked the agent: "${(i.detail ?? "").replace(/\s+/g, " ").slice(0, 160)}"${i.count ? ` (${i.count} files changed)` : ""}`
      : i.kind === "files_edited" ? "edited files in the editor"
      : i.kind === "project_created" ? "created the project"
      : i.kind === "database_created" ? "added a database"
      : i.kind === "published" ? "published it"
      : i.kind === "deployed" ? `deployed it${i.detail ? ` to ${i.detail}` : ""}`
      : i.kind === "imported" ? `imported ${i.detail ?? "a repository"}`
      : `pushed changes to ${i.detail ?? "Git"}`;
    if (p.lines.length < 12 && !p.lines.includes(line)) p.lines.push(line);
    byProject.set(key, p);
  }
  const text = [...byProject.values()].map((p) => `Project "${p.name}":\n${p.lines.map((l) => `- ${l}`).join("\n")}`).join("\n\n");
  const stats: [string, string][] = [...counts.entries()].filter(([k]) => k !== "files_edited").map(([k, n]) => [LABEL[k], String(n)]);
  return { text: text.slice(0, 6000), stats, projects: [...byProject.values()].map((p) => p.name) };
}

function parse(text: string): { highlights: string[]; nextSteps: string[] } | null {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  try {
    const j = JSON.parse(json) as { highlights?: unknown; nextSteps?: unknown };
    const clean = (v: unknown, n: number) => (Array.isArray(v) ? v.map((x) => String(x).replace(/^[-•*\s]+/, "").trim()).filter(Boolean).slice(0, n) : []);
    const r = { highlights: clean(j.highlights, 3), nextSteps: clean(j.nextSteps, 2) };
    return r.highlights.length && r.nextSteps.length ? r : null;
  } catch {
    return null;
  }
}

/** Builds one person's recap (no sending). null when they had no activity. */
export async function buildRecap(sub: string, now = Date.now()): Promise<{ highlights: string[]; nextSteps: string[]; stats: [string, string][]; rawMicro: number; usedModel: boolean } | null> {
  const from = new Date(now - 7 * 86_400_000).toISOString();
  const items = await activitySince(sub, from);
  if (!items.length) return null;
  const week = describeWeek(items);
  const model = getModel(flag("claudeSmallJobs") ? "claude-haiku-5-5" : MODEL);
  try {
    const res = await callModel(
      {
        modelId: model.bedrockModelId,
        system: [{ text: SYSTEM_PROMPT }],
        messages: [{ role: "user", content: [{ text: `This week's activity:\n\n${week.text}` }] }],
        inferenceConfig: { maxTokens: 400, temperature: 0.3 },
      },
      { purpose: "recap" },
    );
    const text = (res.output?.message?.content ?? []).map((b) => ("text" in b ? b.text : "")).join("");
    const usage = { inputTokens: res.usage?.inputTokens ?? 0, outputTokens: res.usage?.outputTokens ?? 0 };
    const rawMicro = computeCharge(usage, model.pricing).rawCostMicro;
    const parsed = parse(text);
    if (parsed) return { ...parsed, stats: week.stats, rawMicro, usedModel: true };
  } catch (e) {
    console.warn("recap model failed, using the plain summary", (e as Error).message);
  }
  // Plain fallback, built from the facts only.
  return {
    highlights: week.projects.slice(0, 3).map((p) => `You worked on ${p}.`),
    nextSteps: [`Ask Codaq to add the next feature to ${week.projects[0] ?? "your app"}.`, "Ask Codaq \"is it ready to go live?\" to run the go-live checklist before you share it."],
    stats: week.stats,
    rawMicro: 0,
    usedModel: false,
  };
}

async function sendRecap(sub: string, weekEnd: string): Promise<"sent" | "skipped"> {
  const profile = (await getProfile(sub)) as (Awaited<ReturnType<typeof getProfile>> & { firstName?: string; notificationPrefs?: object }) | null;
  if (!profile?.email || profile.status !== "ACTIVE" || !mayEmail(profile.notificationPrefs, "recap")) return "skipped";
  const recap = await buildRecap(sub);
  if (!recap) return "skipped";
  const links = emailLinks();
  const weekLabel = `week of ${new Date(Date.parse(weekEnd) - 6 * 86_400_000).toUTCString().slice(5, 11)}`;
  const content = weeklyRecap({ name: profile.firstName, weekLabel, highlights: recap.highlights, nextSteps: recap.nextSteps, stats: recap.stats, appUrl: `${links.appUrl}/home`, preferencesUrl: `${links.appUrl}/settings?tab=notifications` }, links);
  const r = await sendEmail({ to: profile.email, content, category: "noreply", idempotencyKey: `recap#${sub}#${weekEnd}` });
  if (r.skipped === "duplicate") return "skipped";
  await notify(sub, { kind: "recap", title: "Your week on Codaq", body: recap.highlights.join(" "), url: "/home" });
  await addStats({ recap_sent: 1, recap_rawMicro: recap.rawMicro, recap_fallback: recap.usedModel ? 0 : 1 }).catch(() => undefined);
  return "sent";
}

export const main = async (
  event: { only?: string; dryRun?: boolean; subs?: string[]; weekEnd?: string } = {},
  context?: { getRemainingTimeInMillis?: () => number; invokedFunctionArn?: string },
) => {
  if (event.only && event.dryRun) return { recap: await buildRecap(event.only) };
  const weekEnd = event.weekEnd ?? new Date().toISOString().slice(0, 10);
  const days = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(weekEnd) - i * 86_400_000).toISOString().slice(0, 10));
  const subs = event.subs ?? (event.only ? [event.only] : await activeUsers(days));
  let sent = 0;
  let i = 0;
  const left = () => context?.getRemainingTimeInMillis?.() ?? Infinity;
  while (i < subs.length && left() > 90_000) {
    const batch = subs.slice(i, i + 5);
    i += batch.length;
    const results = await Promise.all(batch.map((s) => sendRecap(s, weekEnd).catch((e) => (console.error("recap failed", { sub: s, error: (e as Error).message }), "skipped" as const))));
    sent += results.filter((r) => r === "sent").length;
  }
  // Too many for one run: carry on in a fresh invocation.
  if (i < subs.length && context?.invokedFunctionArn) {
    await lambda.send(new InvokeCommand({ FunctionName: context.invokedFunctionArn, InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ subs: subs.slice(i), weekEnd })) }));
  }
  console.log(JSON.stringify({ event: "WEEKLY_RECAP", weekEnd, people: subs.length, processed: i, sent }));
  return { people: subs.length, processed: i, sent };
};
