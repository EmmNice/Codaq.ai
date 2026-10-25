import { describe, expect, it } from "vitest";
import { verifyTurnstile } from "./turnstile.js";

const reply = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;

describe("verifyTurnstile", () => {
  it("accepts a valid token and rejects a bad one", async () => {
    expect(await verifyTurnstile("tok", "secret", "1.2.3.4", reply({ success: true }))).toBe("ok");
    expect(await verifyTurnstile("tok", "secret", undefined, reply({ success: false, "error-codes": ["invalid-input-response"] }))).toBe("invalid");
    expect(await verifyTurnstile("tok", "secret", undefined, reply({ success: false, "error-codes": ["timeout-or-duplicate"] }))).toBe("invalid");
    expect(await verifyTurnstile("", "secret", undefined, reply({ success: true }))).toBe("invalid");
  });
  it("fails open (unavailable) on outages and on our own misconfiguration, so real people aren't blocked", async () => {
    expect(await verifyTurnstile("tok", "bad", undefined, reply({ success: false, "error-codes": ["invalid-input-secret"] }))).toBe("unavailable");
    expect(await verifyTurnstile("tok", "secret", undefined, reply({}, false))).toBe("unavailable");
    const boom = (async () => {
      throw new Error("network");
    }) as unknown as typeof fetch;
    expect(await verifyTurnstile("tok", "secret", undefined, boom)).toBe("unavailable");
  });
  it("sends the secret, token and IP to Cloudflare", async () => {
    let sent: URLSearchParams | null = null;
    const spy = (async (_u: string, init: { body: URLSearchParams }) => ((sent = init.body), { ok: true, json: async () => ({ success: true }) })) as unknown as typeof fetch;
    await verifyTurnstile("tok", "sec", "9.9.9.9", spy);
    expect(Object.fromEntries(sent!)).toEqual({ secret: "sec", response: "tok", remoteip: "9.9.9.9" });
  });
});
