import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyEmailCode } from "@codaq/core";

const sesSend = vi.fn();
vi.mock("@aws-sdk/client-sesv2", () => ({
  SESv2Client: class {
    send = sesSend;
  },
  SendEmailCommand: class {
    constructor(public input: Record<string, unknown>) {}
  },
}));

const ddbSend = vi.fn();
vi.mock("./db.js", () => ({
  ddb: { send: (c: unknown) => ddbSend(c) },
  nowIso: () => "2026-10-23T12:00:00.000Z",
  ttlIn: (s: number) => s,
}));

const { sendEmail } = await import("./email.js");

const content = verifyEmailCode({ code: "123456" });

beforeEach(() => {
  sesSend.mockReset().mockResolvedValue({ MessageId: "msg-1" });
  ddbSend.mockReset().mockResolvedValue({});
  process.env.EMAIL_FROM = "Codaq <noreply@getcodaq.com>";
  process.env.EMAIL_DOMAIN = "getcodaq.com";
  process.env.TABLE_NAME = "codaq-test";
});
afterEach(() => {
  delete process.env.EMAIL_ENABLED;
});

describe("SES sending service", () => {
  it("does nothing (and never calls SES) when disabled", async () => {
    const r = await sendEmail({ to: "a@b.com", content, category: "noreply" });
    expect(r).toEqual({ sent: false, skipped: "disabled" });
    expect(sesSend).not.toHaveBeenCalled();
  });

  it("sends with the branded From, HTML and plain-text when enabled", async () => {
    process.env.EMAIL_ENABLED = "true";
    const r = await sendEmail({ to: "a@b.com", content, category: "noreply" });
    expect(r.sent).toBe(true);
    expect(r.messageId).toBe("msg-1");
    const input = sesSend.mock.calls[0]![0].input;
    expect(input.FromEmailAddress).toBe("Codaq <noreply@getcodaq.com>");
    expect(input.Destination.ToAddresses).toEqual(["a@b.com"]);
    expect(input.Content.Simple.Body.Html.Data).toContain("<!doctype html>");
    expect(input.Content.Simple.Body.Text.Data).toContain("123456");
    expect(input.ReplyToAddresses).toBeUndefined(); // noreply has no reply-to
  });

  it("maps each category to the right reply-to alias", async () => {
    process.env.EMAIL_ENABLED = "true";
    for (const [category, alias] of [
      ["support", "support@getcodaq.com"],
      ["security", "security@getcodaq.com"],
      ["billing", "billing@getcodaq.com"],
      ["privacy", "privacy@getcodaq.com"],
    ] as const) {
      sesSend.mockClear();
      await sendEmail({ to: "a@b.com", content, category });
      expect(sesSend.mock.calls[0]![0].input.ReplyToAddresses).toEqual([alias]);
    }
  });

  it("is idempotent: the same key is not sent twice", async () => {
    process.env.EMAIL_ENABLED = "true";
    ddbSend.mockResolvedValueOnce({}); // first claim succeeds
    const r1 = await sendEmail({ to: "a@b.com", content, category: "billing", idempotencyKey: "evt-1" });
    expect(r1.sent).toBe(true);
    ddbSend.mockRejectedValueOnce(Object.assign(new Error("exists"), { name: "ConditionalCheckFailedException" })); // second claim fails
    const r2 = await sendEmail({ to: "a@b.com", content, category: "billing", idempotencyKey: "evt-1" });
    expect(r2).toEqual({ sent: false, skipped: "duplicate" });
    expect(sesSend).toHaveBeenCalledTimes(1); // only the first actually sent
  });

  it("never throws on SES failure (best-effort delivery)", async () => {
    process.env.EMAIL_ENABLED = "true";
    sesSend.mockRejectedValueOnce(new Error("SES down"));
    const r = await sendEmail({ to: "a@b.com", content, category: "noreply" });
    expect(r.sent).toBe(false);
  });
});
