// Browser side of payments. The browser never decides the amount or whether a payment succeeded:
// it asks the server to start a checkout, sends the customer to the provider's page, and on return
// asks the server for the verified result.
// Codaq module: payments.
import { api } from "./api.js";

function remember(reference) {
  try {
    sessionStorage.setItem("codaq:lastPayment", reference);
  } catch {
    /* unavailable */
  }
}

/**
 * Starts a checkout for something the server knows the price of, then goes to the payment page.
 * Pass the router's navigate so in-app pages (the demo checkout) open without a page load.
 */
export async function startCheckout({ purpose, purposeId, provider, navigate }) {
  const r = await api("/api/payments/checkout", { method: "POST", body: { purpose, purposeId, provider } });
  remember(r.reference);
  if (r.authorizationUrl.startsWith("#/") && navigate) navigate(r.authorizationUrl.slice(1));
  else window.location.assign(r.authorizationUrl);
  return r;
}

/** The payment reference after returning from the provider (?reference= or ?trxref= or ?tx_ref=). */
export function returnedReference(routerSearch = "") {
  for (const qs of [routerSearch, window.location.search, window.location.hash.split("?")[1] ?? ""]) {
    const p = new URLSearchParams(qs);
    const ref = p.get("reference") || p.get("trxref") || p.get("tx_ref");
    if (ref) return ref;
  }
  try {
    return sessionStorage.getItem("codaq:lastPayment");
  } catch {
    return null;
  }
}

/**
 * Polls the server until the payment is final (success, failed, abandoned) or time runs out.
 * Webhooks can arrive a few seconds after the customer returns.
 */
export async function waitForPayment(reference, { timeoutMs = 30_000, intervalMs = 2_500 } = {}) {
  const until = Date.now() + timeoutMs;
  let last;
  while (Date.now() < until) {
    last = await api(`/api/payments/${encodeURIComponent(reference)}`);
    if (last.status !== "pending") return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return last;
}
