/**
 * Knowledge base in the console: staff articles (create, edit, unpublish, delete), the built-in
 * articles from the code (read-only), and what customers have been asking the assistant.
 */
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { builtinKnowledge, defaultPlanModels } from "@codaq/core";
import { z } from "zod";
import { answer } from "../lib/assistant.js";
import { ddb, newId } from "../lib/db.js";
import { env } from "../lib/env.js";
import { ArticleBody, deleteArticle, listArticles, saveArticle } from "../lib/knowledge.js";
import { platformConfig } from "../lib/platform-config.js";
import { lastDays, staffAudit } from "./common.js";
import type { Staff } from "./rbac.js";

export { ArticleBody };
export const TestQuestionBody = z.object({ question: z.string().trim().min(3).max(1000) });

async function recentQuestions(days = 3) {
  const out: Record<string, unknown>[] = [];
  for (const day of lastDays(days)) {
    const r = await ddb.send(new QueryCommand({ TableName: env.tableName, IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :p", ExpressionAttributeValues: { ":p": `ASSIST#${day}` }, ScanIndexForward: false, Limit: 100 }));
    out.push(...(r.Items ?? []).map((i) => ({ at: i.GSI2SK?.split("#")[0], question: i.question, reply: i.reply, topic: i.topic, needsHuman: i.needsHuman, plan: i.plan, signedIn: Boolean(i.sub) })));
  }
  return out.slice(0, 150);
}

export async function knowledgeOverview() {
  const config = await platformConfig();
  const [articles, questions] = await Promise.all([listArticles(), recentQuestions()]);
  return {
    articles,
    builtin: builtinKnowledge(config.planModels ?? defaultPlanModels()).map((a) => ({ id: a.id, title: a.title, tags: a.tags, body: a.body })),
    questions,
    model: config.supportModel,
  };
}

export async function createArticle(staff: Staff, body: z.infer<typeof ArticleBody>) {
  const article = await saveArticle(null, body, staff.email);
  await staffAudit(staff, "KB_CREATE", article.id, { title: body.title, status: body.status });
  return { article };
}

export async function updateArticle(staff: Staff, id: string, body: z.infer<typeof ArticleBody>) {
  const article = await saveArticle(id, body, staff.email);
  await staffAudit(staff, "KB_UPDATE", id, { title: body.title, status: body.status });
  return { article };
}

export async function removeArticle(staff: Staff, id: string) {
  await deleteArticle(id);
  await staffAudit(staff, "KB_DELETE", id, {});
  return { ok: true };
}

/** Ask the assistant as an anonymous visitor would, to check an article works. */
export async function testQuestion(body: z.infer<typeof TestQuestionBody>) {
  return answer({ sessionId: `staff-test-${newId()}`, turns: [{ role: "user", text: body.question }], account: null, ip: "console" });
}
