// Payment settings. Test mode is the default; live mode must be switched on explicitly and then
// refuses sandbox keys, the test checkout and API base-URL overrides.
// Secrets come only from environment variables (stored encrypted by Codaq): never from code or the browser.
// Codaq module: payments.

export const PROVIDERS = ["bachs"];

/** Currencies Bachs can price a checkout in (of the ones this app formats). */
export const PAYABLE_CURRENCIES = ["NGN", "GHS", "KES", "USD"];

export function paymentsMode() {
  return process.env.PAYMENTS_MODE === "live" ? "live" : "test";
}

const KEY_RULES = {
  bachs: { env: "BACHS_SECRET_KEY", test: /^sk_sandbox_/, live: /^sk_live_/ },
};

export class PaymentConfigError extends Error {}

/** The secret key for a provider, checked against the mode. Null in test mode when none is set (test checkout). */
export function secretKey(provider) {
  const rule = KEY_RULES[provider];
  if (!rule) throw new PaymentConfigError(`Unknown payment provider: ${provider}`);
  const key = process.env[rule.env]?.trim();
  const mode = paymentsMode();
  if (!key) {
    if (mode === "live") throw new PaymentConfigError(`${rule.env} is not set. Add your live key in the project's secrets before going live.`);
    return null;
  }
  if (mode === "live" && !rule.live.test(key)) throw new PaymentConfigError(`${rule.env} is not a live key (sk_live_...), but PAYMENTS_MODE is live.`);
  if (mode === "test" && !rule.test.test(key)) throw new PaymentConfigError(`${rule.env} is a live key, but PAYMENTS_MODE is test. Use your sandbox key (sk_sandbox_...), or set PAYMENTS_MODE=live when you are ready.`);
  return key;
}

/** The webhook signing secret (shown once when you add the webhook endpoint in Bachs). */
export function webhookSecret() {
  return process.env.BACHS_WEBHOOK_SECRET?.trim() || null;
}

/** API base URL: the sandbox for sandbox keys, live for live keys. Overrides (for local mocks) are refused in live mode. */
export function baseUrl(provider, key = "") {
  const override = process.env[`${provider.toUpperCase()}_BASE_URL`];
  if (override) {
    if (paymentsMode() === "live") throw new PaymentConfigError(`${provider.toUpperCase()}_BASE_URL can't be overridden in live mode.`);
    return override.replace(/\/$/, "");
  }
  return key.startsWith("sk_live_") ? "https://api.bachs.io" : "https://sandbox-api.bachs.io";
}

export function defaultProvider() {
  return "bachs";
}

/** Where customers return after paying (the app's page that asks the server for the result). */
export function callbackUrl(path = "/#/payment/return") {
  const base = (process.env.PUBLIC_APP_URL ?? "http://localhost:5173").replace(/\/$/, "");
  if (paymentsMode() === "live" && !base.startsWith("https://")) throw new PaymentConfigError("PUBLIC_APP_URL must be https in live mode.");
  return `${base}${path}`;
}

/** Public URL of this API (used by the test-mode checkout page). */
export function apiUrl() {
  return (process.env.PUBLIC_API_URL ?? `http://localhost:${process.env.PORT ?? 8080}`).replace(/\/$/, "");
}
