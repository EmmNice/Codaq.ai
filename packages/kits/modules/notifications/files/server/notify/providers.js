// SMS / WhatsApp providers behind one interface: send({ to, text, channel }) → { id }.
// Choose with NOTIFY_PROVIDER = termii | twilio | africastalking | console (development only).
// Keys come from environment variables only. Codaq module: notifications.

export class NotifyError extends Error {
  constructor(provider, message, retryable = false) {
    super(`${provider}: ${message}`);
    this.provider = provider;
    this.retryable = retryable;
  }
}

async function request(provider, url, init) {
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    throw new NotifyError(provider, e?.name === "TimeoutError" ? "timed out" : "network error", true);
  }
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  if (!res.ok) throw new NotifyError(provider, String(json?.message ?? json?.error ?? `HTTP ${res.status}`).slice(0, 160), res.status >= 500 || res.status === 429);
  return json ?? {};
}

const need = (name) => {
  const v = process.env[name]?.trim();
  if (!v) throw new NotifyError("config", `${name} is not set`);
  return v;
};

export const PROVIDERS = {
  /** Termii (Nigeria-first). channel "dnd" reaches numbers on Do-Not-Disturb for transactional messages. */
  termii: {
    channels: ["sms", "whatsapp"],
    async send({ to, text, channel }) {
      const base = (process.env.TERMII_BASE_URL ?? "https://v3.api.termii.com").replace(/\/$/, "");
      const r = await request("termii", `${base}/api/sms/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          api_key: need("TERMII_API_KEY"),
          to: to.replace(/^\+/, ""),
          from: need("TERMII_SENDER_ID"),
          sms: text,
          type: "plain",
          channel: channel === "whatsapp" ? "whatsapp" : process.env.TERMII_SMS_CHANNEL ?? "dnd",
        }),
      });
      return { id: String(r.message_id ?? r.messageId ?? "") };
    },
  },

  /** Twilio. WhatsApp business-initiated messages need an approved template outside a 24-hour chat. */
  twilio: {
    channels: ["sms", "whatsapp"],
    async send({ to, text, channel }) {
      const sid = need("TWILIO_ACCOUNT_SID");
      const from = channel === "whatsapp" ? `whatsapp:${need("TWILIO_WHATSAPP_FROM")}` : need("TWILIO_SMS_FROM");
      const base = (process.env.TWILIO_BASE_URL ?? "https://api.twilio.com").replace(/\/$/, "");
      const r = await request("twilio", `${base}/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
        method: "POST",
        headers: { authorization: `Basic ${Buffer.from(`${sid}:${need("TWILIO_AUTH_TOKEN")}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ To: channel === "whatsapp" ? `whatsapp:${to}` : to, From: from, Body: text }),
      });
      return { id: String(r.sid ?? "") };
    },
  },

  /** Africa's Talking (SMS). AT_USERNAME=sandbox uses their sandbox. */
  africastalking: {
    channels: ["sms"],
    async send({ to, text }) {
      const username = need("AT_USERNAME");
      const base = process.env.AT_BASE_URL ?? (username === "sandbox" ? "https://api.sandbox.africastalking.com" : "https://api.africastalking.com");
      const body = new URLSearchParams({ username, to, message: text });
      if (process.env.AT_SENDER_ID) body.set("from", process.env.AT_SENDER_ID);
      const r = await request("africastalking", `${base.replace(/\/$/, "")}/version1/messaging`, {
        method: "POST",
        headers: { apiKey: need("AT_API_KEY"), accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
        body,
      });
      const rec = r.SMSMessageData?.Recipients?.[0];
      if (rec && !/success/i.test(rec.status ?? "")) throw new NotifyError("africastalking", rec.status ?? "rejected");
      return { id: String(rec?.messageId ?? "") };
    },
  },

  /** Development only: prints a masked line and keeps the message in memory for tests. */
  console: {
    channels: ["sms", "whatsapp"],
    outbox: [],
    async send({ to, text, channel }) {
      if (process.env.NODE_ENV === "production") throw new NotifyError("console", "the console provider is for development; set NOTIFY_PROVIDER");
      PROVIDERS.console.outbox.push({ to, text, channel, at: new Date().toISOString() });
      if (PROVIDERS.console.outbox.length > 200) PROVIDERS.console.outbox.shift();
      console.log(`[notify:${channel}] to ${to.slice(0, 7)}*** (${text.length} chars)`);
      return { id: `console_${PROVIDERS.console.outbox.length}` };
    },
  },
};
