/**
 * AWS documentation for apps that use the user's own AWS (capability awsDocs).
 *
 * Uses AWS's public documentation server over MCP. It needs no credentials and has no access to
 * any AWS account: it only searches and reads public AWS docs. The same guardrails as
 * component_docs apply (agent/mcp-docs.ts): https only, public addresses only, no redirects,
 * 10 s timeout, capped answers. The address is fixed here; the agent never supplies one.
 *
 * The tool is offered only when the project or the request involves AWS, so the agent doesn't
 * bring up AWS with users who don't use it (see CONFIDENTIAL_SUPPLIERS).
 */
import { callDocsTool, DocsError, type DocsDeps } from "./mcp-docs.js";

type FileMap = Record<string, string>;

export const AWS_DOCS_ENDPOINT = "https://knowledge-mcp.global.api.aws";
export const AWS_DOCS_MAX_CALLS = 6;
/** Characters of one page the agent reads at a time. */
export const AWS_DOCS_PAGE_CHARS = 8_000;
const SNIPPET_CHARS = 700;
const SEARCH_RESULTS = 4;

/** Hosts the server reads pages from. Checked here too, so a bad URL costs no call. */
const READABLE = [/^docs\.aws\.amazon\.com$/, /^aws\.amazon\.com$/, /^repost\.aws$/, /^docs\.amplify\.aws$/];

/** Package names and imports that mean the app talks to AWS itself. */
const AWS_DEPENDENCY = /^(@aws-sdk\/|aws-sdk$|@aws-amplify\/|aws-amplify$|aws-cdk-lib$|aws-cdk$|@aws-cdk\/|@aws-lambda-powertools\/|boto3$|botocore$|aws-cdk\.)/;
const AWS_IN_REQUEST = /\b(aws|amazon web services|amazon s3|s3 bucket|dynamodb|aws lambda|cognito|amplify|boto3|cloudformation|aws cdk|sqs|sns|ses|bedrock|cloudfront|route ?53|iam (role|policy|user))\b/i;

/** True when the project's dependencies or the user's request involve AWS. */
export function involvesAws(files: FileMap, request: string): boolean {
  if (AWS_IN_REQUEST.test(request)) return true;
  for (const [path, content] of Object.entries(files)) {
    const name = path.split("/").pop() ?? "";
    if (name === "package.json") {
      try {
        const pkg = JSON.parse(content) as Record<string, Record<string, string> | undefined>;
        const deps = { ...pkg.dependencies, ...pkg.devDependencies };
        if (Object.keys(deps).some((d) => AWS_DEPENDENCY.test(d))) return true;
      } catch {
        /* not valid JSON yet */
      }
    } else if (name === "requirements.txt" || name === "pyproject.toml") {
      if (/^\s*"?(boto3|botocore|aws-cdk-lib|aws-lambda-powertools)\b/im.test(content)) return true;
    } else if (name === "go.mod") {
      if (/github\.com\/aws\/aws-sdk-go/.test(content)) return true;
    }
  }
  return false;
}

/** A page URL the server can read, or null. */
export function readableUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (!READABLE.some((re) => re.test(host))) return null;
  if (host === "aws.amazon.com" && url.pathname.startsWith("/marketplace")) return null;
  if (host === "repost.aws" && !url.pathname.startsWith("/knowledge-center")) return null;
  return url.toString();
}

/** The server wraps results as JSON text: {"content":{"result":[...]}} or {"errorMessage": "..."}. */
function unwrap(text: string): unknown[] {
  let parsed: { content?: { result?: unknown[] }; errorMessage?: string };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    throw new DocsError("The AWS documentation server sent an unreadable answer.");
  }
  if (parsed.errorMessage) throw new DocsError(`The AWS documentation server returned an error: ${String(parsed.errorMessage).slice(0, 200)}`);
  return Array.isArray(parsed.content?.result) ? parsed.content.result : [];
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

export async function searchAwsDocs(query: string, deps?: DocsDeps): Promise<string> {
  const text = await callDocsTool(AWS_DOCS_ENDPOINT, "aws___search_documentation", { search_phrase: query, limit: SEARCH_RESULTS }, deps);
  const results = unwrap(text) as { title?: string; url?: string; context?: string }[];
  if (!results.length) return "(no results)";
  return results
    .map((r, i) => `${i + 1}. ${r.title ?? "(untitled)"}\n${r.url ?? ""}\n${clip((r.context ?? "").replace(/\n{3,}/g, "\n\n").trim(), SNIPPET_CHARS)}`)
    .join("\n\n");
}

export async function readAwsDoc(url: string, startIndex = 0, deps?: DocsDeps): Promise<string> {
  const page = readableUrl(url);
  if (!page) throw new DocsError("Only AWS documentation pages can be read (docs.aws.amazon.com, aws.amazon.com, repost.aws/knowledge-center, docs.amplify.aws). Use a URL from a search result.");
  const text = await callDocsTool(AWS_DOCS_ENDPOINT, "aws___read_documentation", { requests: [{ url: page, max_length: AWS_DOCS_PAGE_CHARS, start_index: Math.max(0, Math.floor(startIndex)) }] }, deps);
  const [r] = unwrap(text) as { status?: string; content?: string; url?: string }[];
  if (!r) return "(empty page)";
  if (r.status && r.status !== "SUCCESS") throw new DocsError(`The page couldn't be read (${clip(String(r.status), 60)}).`);
  return r.content ?? "(empty page)";
}
