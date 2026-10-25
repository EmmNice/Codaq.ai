// Payment settings. Test mode is the default; live mode must be switched on explicitly and then
// refuses test keys, mock checkouts and API base-URL overrides.
// Secrets come only from environment variables (stored encrypted by Codaq): never from code or the browser.
// Codaq module: payments.

export const PROVIDERS = ["paystack", "flutterwave"];

export function paymentsMode() {
  return process.env.PAYMENTS_MODE === "live" ? "live" : "test";
}

const KEY_RULES = {
  paystack: { env: "PAYSTACK_SECRET_KEY", test: /^sk_test_/, live: /^sk_live_/ },
  flutterwave: { env: "FLUTTERWAVE_SECRET_KEY", test: /^FLWSECK_TEST-/, live: /^FLWSECK-/ },
};

export class PaymentConfigError extends Error {}

/** The secret key for a provider, checked against the mode. Null in test mode when none is set (mock). */
export function secretKey(provider) {
  const rule = KEY_RULES[provider];
  if (!rule) throw new PaymentConfigError(`Unknown payment provider: ${provider}`);
  const key = process.env[rule.env]?.trim();
  const mode = paymentsMode();
  if (!key) {
    if (mode === "live") throw new PaymentConfigError(`${rule.env} is not set. Add your live key in the project's secrets before going live.`);
    return null;
  }
  if (mode === "live" && !rule.live.test(key)) throw new PaymentConfigError(`${rule.env} is not a live key, but PAYMENTS_MODE is live.`);
  if (mode === "test" && !rule.test.test(key)) throw new PaymentConfigError(`${rule.env} is a live key, but PAYMENTS_MODE is test. Use a test key, or set PAYMENTS_MODE=live when you are ready.`);
  return key;
}

/** API base URL. Overrides (for local mocks) are refused in live mode. */
export function baseUrl(provider) {
  const defaults = { paystack: "https://api.paystack.co", flutterwave: "https://api.flutterwave.com/v3" };
  const override = process.env[`${provider.toUpperCase()}_BASE_URL`];
  if (override) {
    if (paymentsMode() === "live") throw new PaymentConfigError(`${provider.toUpperCase()}_BASE_URL can't be overridden in live mode.`);
    return override.replace(/\/$/, "");
  }
  return defaults[provider];
}

export function defaultProvider() {
  const p = process.env.PAYMENTS_PROVIDER ?? "paystack";
  return PROVIDERS.includes(p) ? p : "paystack";
}

/** Where customers return after paying (the app's page that asks the server for the result). */
export function callbackUrl(path = "/#/payment/return") {
  const base = (process.env.PUBLIC_APP_URL ?? "http://localhost:5173").replace(/\/$/, "");
  if (paymentsMode() === "live" && !base.startsWith("https://")) throw new PaymentConfigError("PUBLIC_APP_URL must be https in live mode.");
  return `${base}${path}`;
}

/** Public URL of this API (used by the test-mode mock checkout page). */
export function apiUrl() {
  return (process.env.PUBLIC_API_URL ?? `http://localhost:${process.env.PORT ?? 8080}`).replace(/\/$/, "");
}
