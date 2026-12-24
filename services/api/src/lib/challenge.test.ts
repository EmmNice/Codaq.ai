import { describe, expect, it, vi } from "vitest";
import { solvePow } from "@codaq/core";

const used = vi.hoisted(() => new Set<string>());
vi.mock("./secrets.js", () => ({ appSecret: async () => ({ signupHmacKey: "test-key-0123456789" }) }));
vi.mock("./db.js", async (orig) => ({
  ...(await orig<typeof import("./db.js")>()),
  ddb: {
    send: async (c: { input: { Item: { PK: string } } }) => {
      if (used.has(c.input.Item.PK)) throw Object.assign(new Error("exists"), { name: "ConditionalCheckFailedException" });
      used.add(c.input.Item.PK);
      return {};
    },
  },
}));
process.env.TABLE_NAME = "test";
const { issueChallenge, redeemChallenge } = await import("./challenge.js");

describe("sign-up challenge", () => {
  it("a solved challenge is accepted exactly once", async () => {
    const c = await issueChallenge(10, 600);
    const nonce = (await solvePow(c.token))!;
    expect(await redeemChallenge(c.token, nonce, 10)).toBe("ok");
    expect(await redeemChallenge(c.token, nonce, 10)).toBe("reused");
  });
  it("rejects forged, tampered, too-easy, expired and unsolved challenges", async () => {
    const c = await issueChallenge(8, 600);
    const nonce = (await solvePow(c.token))!;
    expect(await redeemChallenge(c.token.replace(/\.(\d+)\./, ".4."), nonce, 4)).toBe("invalid"); // lowered difficulty breaks the MAC
    expect(await redeemChallenge(c.token.slice(0, -2) + "AA", nonce, 8)).toBe("invalid");
    expect(await redeemChallenge(c.token, nonce, 12)).toBe("too_easy");
    expect(await redeemChallenge("v1.123", nonce, 8)).toBe("invalid");
    const old = await issueChallenge(8, 60, Date.now() - 120_000);
    expect(await redeemChallenge(old.token, (await solvePow(old.token))!, 8)).toBe("expired");
    const fresh = await issueChallenge(16, 600);
    expect(await redeemChallenge(fresh.token, "0", 16)).toBe("unsolved");
  });
});
