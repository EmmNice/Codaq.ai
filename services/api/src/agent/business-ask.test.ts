import { describe, expect, it } from "vitest";
import { DETAILS_COUNTDOWN_SECONDS, DETAILS_HOLD_SECONDS, PLACEHOLDER_BUSINESS } from "@codaq/core";
import { askBusinessDetails, type AskDeps } from "./business-ask.js";
import { Details } from "../ws/handlers.js";

/** A fake clock: sleeping advances time instantly. */
function harness(over: Partial<AskDeps> & { answerAt?: number; answer?: { values: Record<string, string>; skip: boolean }; holdAt?: number; delivered?: boolean } = {}) {
  let t = 1_000_000;
  const start = t;
  const sent: Record<string, unknown>[] = [];
  const lines: string[] = [];
  const deps: AskDeps = {
    autonomous: false,
    send: async (m) => {
      sent.push(m);
      return over.delivered ?? true;
    },
    stream: (l) => void lines.push(l),
    getAnswer: async () => (over.answer && t - start >= (over.answerAt ?? 0) ? over.answer : null),
    isHeld: async () => over.holdAt !== undefined && t - start >= over.holdAt,
    stopRequested: async () => false,
    newId: () => "req-1",
    latest: start + 10 * 60_000,
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
    ...over,
  };
  return { deps, sent, lines, elapsed: () => t - start };
}
const BAKERY = "Build a website for my bakery in Covent Garden";

describe("ask first: business details", () => {
  it("asks with a countdown and uses the user's answer; nothing is invented", async () => {
    const h = harness({ answerAt: 4_000, answer: { values: { brandName: "Crumb & Co", phone: "020 7946 0018" }, skip: false } });
    const r = await askBusinessDetails(BAKERY, h.deps);
    expect(h.sent[0]).toMatchObject({ type: "details_request", requestId: "req-1", seconds: DETAILS_COUNTDOWN_SECONDS });
    expect((h.sent[0]!.fields as { key: string }[]).map((f) => f.key)).toEqual(["brandName", "address", "phone", "email", "hours"]);
    expect(h.sent.at(-1)).toEqual({ type: "details_resolved", requestId: "req-1", outcome: "provided" });
    expect(r.outcome).toBe("provided");
    expect(r.business.details).toMatchObject({ brandName: "Crumb & Co", phone: "020 7946 0018", address: PLACEHOLDER_BUSINESS.address });
    expect(r.business.placeholders).toEqual(["address", "email", "hours"]);
    expect(h.elapsed()).toBeLessThan(6_000);
  });

  it("falls back to placeholders when the countdown ends, without stalling", async () => {
    const h = harness();
    const r = await askBusinessDetails(BAKERY, h.deps);
    expect(r.outcome).toBe("timeout");
    expect(r.business.details).toEqual(PLACEHOLDER_BUSINESS);
    expect(h.elapsed()).toBeLessThanOrEqual(DETAILS_COUNTDOWN_SECONDS * 1000 + 3_000);
    expect(h.sent.at(-1)).toMatchObject({ outcome: "timeout" });
  });

  it("Keep building / Skip continues at once with placeholders", async () => {
    const h = harness({ answerAt: 1_000, answer: { values: {}, skip: true } });
    const r = await askBusinessDetails(BAKERY, h.deps);
    expect(r.outcome).toBe("skipped");
    expect(r.business.placeholders).toHaveLength(5);
    expect(h.elapsed()).toBeLessThan(3_000);
  });

  it("holds the countdown once while the user types", async () => {
    const h = harness({ holdAt: 5_000, answerAt: 40_000, answer: { values: { address: "1 Neal Street, London" }, skip: false } });
    const r = await askBusinessDetails(BAKERY, h.deps);
    expect(r.outcome).toBe("provided");
    expect(r.business.details.address).toBe("1 Neal Street, London");
    const late = harness({ holdAt: 5_000 });
    await askBusinessDetails(BAKERY, late.deps);
    expect(late.elapsed()).toBeLessThanOrEqual(5_000 + DETAILS_HOLD_SECONDS * 1000 + 2_000);
    expect(late.elapsed()).toBeGreaterThan(DETAILS_COUNTDOWN_SECONDS * 1000 + 2_000);
  });

  it("doesn't ask when the request already has the details, in autonomous mode, or when nobody is watching", async () => {
    const full = harness();
    const r1 = await askBusinessDetails("Build a website for Ada's Bakery at 12 Market Street, Bristol, phone 0117 496 0000", full.deps);
    expect(r1.outcome).toBe("complete");
    expect(full.sent).toEqual([]);
    expect(r1.business.details.brandName).toBe("Ada's Bakery");

    const auto = harness({ autonomous: true });
    expect((await askBusinessDetails(BAKERY, auto.deps)).outcome).toBe("autonomous");
    expect(auto.sent).toEqual([]);

    const away = harness({ delivered: false });
    expect((await askBusinessDetails(BAKERY, away.deps)).outcome).toBe("timeout");
    expect(away.elapsed()).toBe(0);
  });

  it("the WebSocket answer message is validated", () => {
    expect(Details.safeParse({ action: "details", generationId: "g1", requestId: "req-1", values: { brandName: "X" } }).success).toBe(true);
    expect(Details.safeParse({ action: "details", generationId: "g1", requestId: "req-1", hold: true }).success).toBe(true);
    expect(Details.safeParse({ action: "details", generationId: "g1", requestId: "bad id!", skip: true }).success).toBe(false);
    expect(Details.safeParse({ action: "details", generationId: "g1", requestId: "req-1", values: { brandName: "x".repeat(400) } }).success).toBe(false);
  });
});
