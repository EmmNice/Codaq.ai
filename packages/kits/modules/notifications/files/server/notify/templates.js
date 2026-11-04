// Message templates for SMS and WhatsApp. Keep SMS short: one segment is 160 plain characters.
// {{name}} placeholders are filled from data; money values are passed already formatted.
// Codaq module: notifications.

export const TEMPLATES = {
  otp_code: "{{code}} is your {{app}} code. It expires in {{minutes}} minutes. Never share it with anyone.",
  order_received: "{{app}}: we got your order {{orderCode}} ({{total}}). We'll text you when it's on the way.",
  order_preparing: "{{app}}: your order {{orderCode}} is being prepared.",
  order_out_for_delivery: "{{app}}: order {{orderCode}} is on the way{{riderPart}}. Track: {{trackUrl}}",
  order_delivered: "{{app}}: order {{orderCode}} was delivered. Thank you!",
  delivery_code: "{{app}}: your delivery code for order {{orderCode}} is {{code}}. Give it to the rider only when your order is in your hands.",
  order_cancelled: "{{app}}: order {{orderCode}} was cancelled. {{reason}}",
  booking_confirmed: "{{app}}: booking confirmed for {{service}} on {{when}}{{staffPart}}. Ref {{code}}.",
  booking_reminder: "{{app}}: reminder, {{service}} {{when}}. Reply or call {{phone}} to change it.",
  booking_cancelled: "{{app}}: your booking {{code}} for {{when}} was cancelled.",
  payment_received: "{{app}}: we received {{amount}} for {{purpose}}. Ref {{reference}}.",
  payment_failed: "{{app}}: your payment of {{amount}} didn't go through. You can try again: {{link}}",
  refund_processed: "{{app}}: we refunded {{amount}} (ref {{reference}}). It can take a few days to reach you.",
  contribution_due: "{{app}}: your {{group}} contribution of {{amount}} is due on {{date}}.",
  contribution_received: "{{app}}: {{group}} received your {{amount}} for round {{round}}. Thank you.",
  payout_scheduled: "{{app}}: you're next! {{group}} pays out {{amount}} to you on {{date}}.",
  fee_reminder: "{{app}}: {{student}}'s {{term}} fees balance is {{amount}}. Pay securely: {{link}}",
  result_published: "{{app}}: {{student}}'s {{term}} results are ready. Log in to view them.",
};

const clean = (v) => String(v ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, 120);

/** Fills a template. Unknown placeholders become empty, so messages never show "{{x}}". */
export function render(template, data = {}) {
  const text = TEMPLATES[template];
  if (!text) throw new Error(`Unknown message template: ${template}`);
  return text.replace(/\{\{(\w+)\}\}/g, (_, k) => clean(data[k])).replace(/\s+([.,!])/g, "$1").trim();
}

/** SMS segments for a message (GSM-7: 160 / 153 per part; anything else: 70 / 67). */
export function smsSegments(text) {
  const gsm = /^[\x20-\x7E\n\r£¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ¡ÄÖÑÜ§¿äöñüà€]*$/.test(text);
  const [single, multi] = gsm ? [160, 153] : [70, 67];
  return text.length <= single ? 1 : Math.ceil(text.length / multi);
}
