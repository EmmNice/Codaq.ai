// Email sending for sign-in codes and receipts: EMAIL_PROVIDER = resend | console (development).
// Codaq module: notifications.
import { NotifyError } from "./providers.js";

export async function sendEmail({ to, subject, text }) {
  const provider = process.env.EMAIL_PROVIDER ?? (process.env.NODE_ENV === "production" ? "" : "console");
  if (provider === "console") {
    if (process.env.NODE_ENV === "production") throw new NotifyError("console", "set EMAIL_PROVIDER for production");
    sendEmail.outbox.push({ to, subject, text });
    if (sendEmail.outbox.length > 200) sendEmail.outbox.shift();
    console.log(`[email] to ${to.replace(/^(.).*@/, "$1***@")}: ${subject}`);
    return { id: `console_${sendEmail.outbox.length}` };
  }
  if (provider === "resend") {
    const key = process.env.RESEND_API_KEY;
    const from = process.env.EMAIL_FROM;
    if (!key || !from) throw new NotifyError("resend", "RESEND_API_KEY and EMAIL_FROM must be set");
    let res;
    try {
      res = await fetch(`${process.env.RESEND_BASE_URL ?? "https://api.resend.com"}/emails`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ from, to: [to], subject, text }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new NotifyError("resend", "network error", true);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new NotifyError("resend", String(json?.message ?? `HTTP ${res.status}`).slice(0, 160), res.status >= 500);
    return { id: String(json.id ?? "") };
  }
  throw new NotifyError("config", "EMAIL_PROVIDER is not set (resend)");
}
sendEmail.outbox = [];
