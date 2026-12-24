// Send SMS / WhatsApp messages from templates, independent of the provider:
//   await notify({ to: "+2348031234567", template: "order_received", data: { orderCode, total } });
// Each send is logged in `messages` without the message text (it can hold codes) and with a masked
// number. WhatsApp falls back to SMS when the provider can't do WhatsApp or the send fails.
// Codaq module: notifications.
import { randomUUID } from "node:crypto";
import { maskPhone, normalizePhone } from "../../shared/validation.js";
import { nowIso, query } from "../lib/sql.js";
import { NotifyError, PROVIDERS } from "./providers.js";
import { render } from "./templates.js";

export function providerName() {
  const name = process.env.NOTIFY_PROVIDER ?? (process.env.NODE_ENV === "production" ? "" : "console");
  if (!PROVIDERS[name]) throw new NotifyError("config", "NOTIFY_PROVIDER is not set (termii, twilio or africastalking)");
  return name;
}

async function log(entry) {
  await query(
    "INSERT INTO messages (id, channel, to_masked, template, provider, status, provider_message_id, error, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [randomUUID(), entry.channel, maskPhone(entry.to), entry.template, entry.provider, entry.status, entry.id ?? null, entry.error ?? null, nowIso()],
  ).catch(() => {}); // logging must never break sending
}

/**
 * Sends one templated message. `channel` is "sms" (default) or "whatsapp". Retries once on a
 * temporary provider error. Throws NotifyError when it can't be sent.
 */
export async function notify({ to, template, data = {}, channel = "sms" }) {
  const phone = normalizePhone(to, process.env.DEFAULT_COUNTRY ?? "NG");
  if (!phone) throw new NotifyError("validation", "invalid phone number");
  const text = render(template, { app: process.env.APP_NAME ?? "Our shop", ...data });
  const name = providerName();
  const provider = PROVIDERS[name];
  const channels = channel === "whatsapp" && provider.channels.includes("whatsapp") ? ["whatsapp", "sms"] : ["sms"];
  let lastError;
  for (const ch of channels) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const { id } = await provider.send({ to: phone, text, channel: ch });
        await log({ channel: ch, to: phone, template, provider: name, status: "sent", id });
        return { id, channel: ch, provider: name };
      } catch (e) {
        lastError = e;
        if (!(e instanceof NotifyError && e.retryable) || attempt === 2) break;
        await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }
    await log({ channel: ch, to: phone, template, provider: name, status: "failed", error: String(lastError?.message ?? lastError).slice(0, 200) });
  }
  throw lastError instanceof NotifyError ? lastError : new NotifyError(name, String(lastError?.message ?? lastError));
}

/** Like notify, but never throws: for receipts and status updates that shouldn't block a request. */
export async function notifyQuietly(message) {
  try {
    return await notify(message);
  } catch (e) {
    console.log(JSON.stringify({ level: "warn", msg: "message not sent", template: message.template, error: String(e?.message ?? e) }));
    return null;
  }
}

export { PROVIDERS, render };
