/**
 * The support knowledge base: built-in articles from the code (packages/core/src/support-knowledge.ts)
 * plus articles staff write in the console. The assistant gets the articles that best match the
 * question; staff articles win over a built-in one with the same tag set when both match.
 *
 *   KB#<id> / META   (GSI2 KB, newest first)
 */
import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { builtinKnowledge, defaultPlanModels, type KnowledgeArticle, type PlanModels } from "@codaq/core";
import { z } from "zod";
import { ddb, newId, nowIso } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";

export interface StaffArticle {
  id: string;
  title: string;
  body: string;
  tags: string[];
  status: "published" | "draft";
  updatedBy: string;
  updatedAt: string;
  createdAt: string;
}

export const ArticleBody = z.object({
  title: z.string().trim().min(3).max(160),
  body: z.string().trim().min(10).max(20_000),
  tags: z.array(z.string().trim().toLowerCase().min(2).max(40)).max(12).default([]),
  status: z.enum(["published", "draft"]).default("published"),
});

const key = (id: string) => ({ PK: `KB#${id}`, SK: "META" });
let cache: { at: number; items: StaffArticle[] } | null = null;

export async function listArticles(): Promise<StaffArticle[]> {
  const r = await ddb.send(new QueryCommand({ TableName: env.tableName, IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :p", ExpressionAttributeValues: { ":p": "KB" }, ScanIndexForward: false }));
  return (r.Items ?? []).map(({ PK, SK, GSI2PK, GSI2SK, type, ...a }) => a as StaffArticle);
}

async function publishedArticles(): Promise<StaffArticle[]> {
  if (cache && Date.now() - cache.at < 60_000) return cache.items;
  const items = (await listArticles().catch(() => cache?.items ?? [])).filter((a) => a.status === "published");
  cache = { at: Date.now(), items };
  return items;
}

export async function saveArticle(id: string | null, body: z.infer<typeof ArticleBody>, by: string): Promise<StaffArticle> {
  const now = nowIso();
  const existing = id ? ((await ddb.send(new GetCommand({ TableName: env.tableName, Key: key(id) }))).Item as StaffArticle | undefined) : undefined;
  if (id && !existing) throw new HttpError(404, "ARTICLE_NOT_FOUND");
  const article: StaffArticle = { id: id ?? newId(), ...body, updatedBy: by, updatedAt: now, createdAt: existing?.createdAt ?? now };
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...key(article.id), type: "KB_ARTICLE", ...article, GSI2PK: "KB", GSI2SK: `${article.createdAt}#${article.id}` } }));
  cache = null;
  return article;
}

export async function deleteArticle(id: string) {
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: key(id) }));
  cache = null;
}

const STOP = new Set("a an and are as at be but by can do does for from how i if in is it me my of on or so that the this to was what when where which who why will with you your".split(" "));
const words = (s: string) => s.toLowerCase().match(/[a-z0-9$.]+/g)?.filter((w) => w.length > 1 && !STOP.has(w)) ?? [];

/** Scores an article by how many of the question's words appear in its title, tags and body. */
function score(article: KnowledgeArticle, terms: string[]): number {
  const title = article.title.toLowerCase();
  const tags = article.tags.join(" ");
  const body = article.body.toLowerCase();
  let s = 0;
  for (const t of terms) {
    if (tags.includes(t)) s += 4;
    if (title.includes(t)) s += 3;
    if (body.includes(t)) s += 1;
  }
  return s + (article.source === "staff" ? 0.5 : 0);
}

/**
 * The articles to give the assistant for this conversation: the best matches within a size
 * budget, always including the overview. Staff articles come first on equal footing.
 */
export async function relevantKnowledge(question: string, planModels: PlanModels | null, budgetChars = 24_000): Promise<KnowledgeArticle[]> {
  const staff: KnowledgeArticle[] = (await publishedArticles()).map((a) => ({ id: `staff:${a.id}`, title: a.title, body: a.body, tags: a.tags, source: "staff" }));
  const all = [...staff, ...builtinKnowledge(planModels ?? defaultPlanModels())];
  const terms = words(question);
  const ranked = all.map((a) => ({ a, s: score(a, terms) })).sort((x, y) => y.s - x.s);
  const out: KnowledgeArticle[] = [];
  let used = 0;
  const add = (a: KnowledgeArticle) => {
    if (out.includes(a) || used + a.body.length > budgetChars) return;
    out.push(a);
    used += a.body.length + a.title.length;
  };
  add(all.find((a) => a.id === "builtin:about")!);
  for (const { a, s } of ranked) if (s > 0) add(a);
  // Small knowledge base: everything fits, so include the rest too.
  for (const a of all) add(a);
  return out;
}
