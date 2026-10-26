/**
 * Finds secrets (API keys, tokens, private keys) pasted into a chat message, so they can be removed
 * before the message is stored, shown again or sent to a model. Used by the web app and mobile app
 * (before sending and when displaying) and by the API (authoritative, before anything else).
 *
 * Only shapes that are clearly credentials: a false positive would eat part of a normal message.
 */
const PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk)_(?:live|test|sandbox)_[A-Za-z0-9_-]{12,}/g, // Bachs, Stripe and similar
  /\bsk-(?:proj-|ant-(?:api\d+-)?|or-v1-)?[A-Za-z0-9_-]{20,}/g, // OpenAI, Anthropic, OpenRouter
  /\bwhsec_[A-Za-z0-9_-]{16,}/g, // webhook signing secrets
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, // AWS access key id
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAIza[0-9A-Za-z_-]{35}\b/g, // Google API key
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
  /\bFLWSECK(?:_TEST)?-[A-Za-z0-9-]{16,}/g,
  // "password: …", "api_key = …" with a long value
  /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd)\b\s*[:=]\s*["']?[^\s"']{12,}["']?/gi,
];

export const SECRET_PLACEHOLDER = "[secret removed]";

/** The message with every secret replaced by a placeholder, and how many were found. */
export function maskChatSecrets(text: string): { text: string; found: number } {
  let found = 0;
  let out = text;
  for (const re of PATTERNS) {
    out = out.replace(re, (m) => {
      // Keep the label of a "password: value" pair so the sentence still reads.
      const label = /^([A-Za-z_-]+\s*[:=]\s*)/.exec(m);
      found++;
      return label && !/^(sk|pk|rk|AKIA|ASIA|gh|xox|AIza|eyJ|whsec|glpat|github_pat|FLWSECK|-----)/.test(m) ? `${label[1]}${SECRET_PLACEHOLDER}` : SECRET_PLACEHOLDER;
    });
  }
  return { text: out, found };
}

/** True when nothing but secrets (and punctuation) is left once they are removed. */
export function onlySecrets(text: string): boolean {
  const { text: masked, found } = maskChatSecrets(text);
  return found > 0 && masked.split(SECRET_PLACEHOLDER).join("").replace(/[\s,.;:'"`-]/g, "").length === 0;
}

export const SECRET_REMOVED_MESSAGE =
  "That looked like a secret key, so it wasn't sent or saved. Never paste keys into the chat: when your app needs one, Codaq asks for it in a secure box, or you can add it under Tools → Environment variables. If the key was real, roll it in the provider's dashboard to be safe.";
