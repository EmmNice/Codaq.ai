// Safety net: tests must never reach real payment, SMS or email providers.
const LIVE = /(^|\.)(paystack\.co|flutterwave\.com|termii\.com|twilio\.com|africastalking\.com|resend\.com)$/i;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (LIVE.test(url.hostname)) throw new Error(`Test tried to call a live provider: ${url.hostname}`);
  return realFetch(input, init);
}) as typeof fetch;
process.env.NODE_ENV = "test";
