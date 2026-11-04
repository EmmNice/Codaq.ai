import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  items: new Map<string, Record<string, unknown>>(),
  sent: [] as Record<string, unknown>[],
  sesError: null as null | { name: string },
  verified: new Set<string>(["getcodaq.com"]),
}));
const k = (key: { PK: string; SK: string }) => `${key.PK}|${key.SK}`;

vi.mock("./db.js", () => ({
  newId: () => "c1",
  nowIso: () => "2026-10-27T00:00:00.000Z",
  ttlIn: () => 1,
  ddb: {
    send: async (c: { constructor: { name: string }; input: Record<string, any> }) => {
      const name = c.constructor.name;
      const i = c.input;
      if (name === "GetCommand") return { Item: m.items.get(k(i.Key)) };
      if (name === "PutCommand") {
        const key = k(i.Item);
        if (i.ConditionExpression?.includes("attribute_not_exists") && m.items.has(key)) throw Object.assign(new Error("x"), { name: "ConditionalCheckFailedException" });
        m.items.set(key, { ...i.Item });
        return {};
      }
      if (name === "UpdateCommand") {
        // Like DynamoDB: every name and value passed must be used in the expressions.
        const expr = `${i.UpdateExpression ?? ""} ${i.ConditionExpression ?? ""}`;
        for (const n of Object.keys(i.ExpressionAttributeNames ?? {})) if (!expr.includes(n)) throw new Error(`unused name ${n}`);
        for (const n of Object.keys(i.ExpressionAttributeValues ?? {})) if (!new RegExp(`${n}(?![\\w])`).test(expr)) throw new Error(`unused value ${n}`);
        const key = k(i.Key);
        const cur = m.items.get(key);
        const v = i.ExpressionAttributeValues ?? {};
        // The claim: queued (or retry under the limit) → sending.
        if (i.ConditionExpression?.includes(":queued")) {
          if (!cur || !(cur.status === "queued" || (cur.status === "retry" && Number(cur.attempts) < v[":max"]))) throw Object.assign(new Error("x"), { name: "ConditionalCheckFailedException" });
          const next = { ...cur, status: "sending", attempts: Number(cur.attempts ?? 0) + 1 };
          m.items.set(key, next);
          return { Attributes: next };
        }
        if (cur && v[":s"]) m.items.set(key, { ...cur, status: v[":s"], ...(v[":messageId"] ? { messageId: v[":messageId"] } : {}), ...(v[":error"] ? { error: v[":error"] } : {}), ...(v[":reason"] ? { reason: v[":reason"] } : {}) });
        if (cur && v[":r"] === "retry") m.items.set(key, { ...cur, status: "retry", error: v[":e"] });
        // Campaign counters.
        if (cur && i.UpdateExpression?.includes("#c.")) {
          const counts = { ...(cur.counts as Record<string, number>) };
          for (const [kk, vv] of Object.entries(v)) if (kk.startsWith(":c_")) counts[kk.slice(3)] = (counts[kk.slice(3)] ?? 0) + Number(vv);
          m.items.set(key, { ...m.items.get(key)!, counts });
        }
        if (cur && v[":d"] === "done") m.items.set(key, { ...m.items.get(key)!, status: "done" });
        return {};
      }
      if (name === "QueryCommand") return { Items: [] };
      return {};
    },
  },
}));
vi.mock("@aws-sdk/client-sesv2", () => ({
  SESv2Client: class {
    send = async (c: { constructor: { name: string }; input: Record<string, any> }) => {
      if (c.constructor.name === "GetEmailIdentityCommand") {
        if (m.verified.has(c.input.EmailIdentity)) return { VerifiedForSendingStatus: true };
        throw Object.assign(new Error("nf"), { name: "NotFoundException" });
      }
      if (m.sesError) throw Object.assign(new Error("ses"), m.sesError);
      m.sent.push(c.input);
      return { MessageId: `msg-${m.sent.length}` };
    };
  },
  GetEmailIdentityCommand: class GetEmailIdentityCommand {
    constructor(public input: unknown) {}
  },
  SendEmailCommand: class SendEmailCommand {
    constructor(public input: unknown) {}
  },
}));
vi.mock("@aws-sdk/client-sqs", () => ({ SQSClient: class { send = async () => ({}) }, SendMessageBatchCommand: class { constructor(public input: unknown) {} } }));
vi.mock("./env.js", () => ({ env: { tableName: "t", publicSiteUrl: "https://codaq.example", required: (n: string) => n } }));
vi.mock("./secrets.js", () => ({ appSecret: async () => ({ signupHmacKey: "test-key" }) }));
vi.mock("./rate.js", () => ({ DAY: 86_400_000, hit: async () => 1 }));
vi.mock("./platform-config.js", () => ({ platformConfig: async () => ({ outreach: { companyName: "ENICE Technology Limited", postalAddress: "1 Test Road, Lagos", maxRecipientsPerCampaign: 100, maxPerSenderPerDay: 500 } }) }));

const campaign = { PK: "OUTREACH#c1", SK: "META", id: "c1", status: "sending", subject: "Hi {{first_name|there}}", body: "Hello {{first_name}}, I'm {{sender_first_name}}.", sender: { name: "Michael Okafor", email: "michael@getcodaq.com", replyTo: "michael.real@inbox.example" }, createdBy: { sub: "staff1", email: "m@x", name: "Michael Okafor" }, segment: {}, counts: { audience: 1, sent: 0, failed: 0, skipped: 0 } };
const profile = { PK: "USER#u1", SK: "PROFILE", sub: "u1", email: "ada@example.com", name: "Ada Lovelace", plan: "PRO", status: "ACTIVE", customerId: "cdq_ada" };
const row = { PK: "OUTREACH#c1", SK: "R#u1", sub: "u1", email: "ada@example.com", status: "queued", attempts: 0 };

beforeEach(() => {
  m.items = new Map([
    [k(campaign), { ...campaign, counts: { ...campaign.counts } }],
    [k(profile), { ...profile }],
    [k(row), { ...row }],
  ]);
  m.sent = [];
  m.sesError = null;
  m.verified = new Set(["getcodaq.com"]);
});

describe("outreach sending", () => {
  it("sends one personal email (text + simple HTML) with reply-to, unsubscribe headers and footer, then closes the campaign", async () => {
    const { sendOne } = await import("./outreach.js");
    expect(await sendOne("c1", "u1")).toBe("sent");
    const mail = m.sent[0] as any;
    expect(mail.FromEmailAddress).toBe('"Michael Okafor" <michael@getcodaq.com>');
    expect(mail.ReplyToAddresses).toEqual(["michael.real@inbox.example"]);
    expect(mail.Destination.ToAddresses).toEqual(["ada@example.com"]);
    expect(mail.Content.Simple.Subject.Data).toBe("Hi Ada");
    const html = mail.Content.Simple.Body.Html.Data as string;
    // The HTML footer shows a short "Unsubscribe" link, never the long address.
    expect(html).toMatch(/<a href="https:\/\/codaq\.example\/unsubscribe\?t=[^"]+"[^>]*>Unsubscribe<\/a>/);
    expect(html).not.toMatch(/>https:\/\/codaq\.example\/unsubscribe/);
    expect(html).not.toMatch(/codaq-mark\.png/); // personal notes look like a normal email, no logo
    const text = mail.Content.Simple.Body.Text.Data as string;
    expect(text).toMatch(/^Hello Ada, I'm Michael\./);
    expect(text).toMatch(/Unsubscribe: https:\/\/codaq\.example\/unsubscribe\?t=/);
    expect(text).toContain("ENICE Technology Limited, 1 Test Road, Lagos");
    expect(mail.Content.Simple.Headers.map((h: { Name: string }) => h.Name)).toEqual(["List-Unsubscribe", "List-Unsubscribe-Post"]);
    expect(m.items.get("OUTREACH#c1|R#u1")).toMatchObject({ status: "sent", messageId: "msg-1" });
    expect(m.items.get("OUTREACH#c1|META")).toMatchObject({ status: "done" });
  });
  it("never sends twice (a redelivered message finds the row already handled)", async () => {
    const { sendOne } = await import("./outreach.js");
    await sendOne("c1", "u1");
    expect(await sendOne("c1", "u1")).toBe("skipped");
    expect(m.sent).toHaveLength(1);
  });
  it("re-checks opt-outs at send time", async () => {
    m.items.set("USER#u1|PROFILE", { ...profile, notificationPrefs: { promoEmails: false } });
    const { sendOne } = await import("./outreach.js");
    expect(await sendOne("c1", "u1")).toBe("skipped");
    expect(m.sent).toHaveLength(0);
    expect(m.items.get("OUTREACH#c1|R#u1")).toMatchObject({ status: "skipped", reason: "opted out" });
  });
  it("respects a topic someone turned off, but not other topics", async () => {
    m.items.set("USER#u1|PROFILE", { ...profile, notificationPrefs: { topics: { tips: false } } });
    const { sendOne } = await import("./outreach.js");
    expect(await sendOne("c1", "u1")).toBe("skipped");
    expect(m.items.get("OUTREACH#c1|R#u1")).toMatchObject({ status: "skipped", reason: "turned off this topic" });
  });
  it("delivers an important notice even to someone who unsubscribed, with no unsubscribe link", async () => {
    m.items.set("USER#u1|PROFILE", { ...profile, notificationPrefs: { promoEmails: false } });
    m.items.set("OUTREACH#c1|META", { ...m.items.get("OUTREACH#c1|META")!, category: "important" });
    const { sendOne } = await import("./outreach.js");
    expect(await sendOne("c1", "u1")).toBe("sent");
    const mail = m.sent[0] as any;
    expect(mail.Content.Simple.Headers).toBeUndefined();
    expect(mail.Content.Simple.Body.Text.Data).not.toMatch(/unsubscribe/i);
    expect(mail.Content.Simple.Body.Text.Data).toMatch(/important notice about your Codaq account/);
  });
  it("refuses an unverified sender and records why", async () => {
    m.verified = new Set();
    const { sendOne } = await import("./outreach.js");
    expect(await sendOne("c1", "u1")).toBe("failed");
    expect(String(m.items.get("OUTREACH#c1|R#u1")!.error)).toMatch(/isn't verified/);
  });
  it("retries a temporary provider error, and fails a permanent one at once", async () => {
    const { sendOne, RetryableSendError } = await import("./outreach.js");
    m.sesError = { name: "TooManyRequestsException" };
    await expect(sendOne("c1", "u1")).rejects.toBeInstanceOf(RetryableSendError);
    expect(m.items.get("OUTREACH#c1|R#u1")).toMatchObject({ status: "retry" });
    m.sesError = null;
    expect(await sendOne("c1", "u1")).toBe("sent");
    m.items.set("OUTREACH#c1|R#u1", { ...row });
    m.sesError = { name: "MessageRejected" };
    expect(await sendOne("c1", "u1")).toBe("failed");
  });
});

describe("link address", () => {
  it("uses getcodaq.com once it serves the site, and the current address until then", async () => {
    const { outreachSiteUrl, resetSiteCache } = await import("./outreach.js");
    process.env.OUTREACH_SITE_URL = "https://now.example.net";
    const real = globalThis.fetch;
    try {
      globalThis.fetch = (async () => { throw new Error("no such host"); }) as typeof fetch;
      resetSiteCache();
      expect(await outreachSiteUrl()).toBe("https://now.example.net");
      globalThis.fetch = (async () => new Response(JSON.stringify({ httpApiUrl: "https://api" }), { status: 200 })) as typeof fetch;
      resetSiteCache();
      expect(await outreachSiteUrl()).toBe("https://codaq.example");
      globalThis.fetch = (async () => new Response("<html>parked</html>", { status: 200 })) as typeof fetch;
      resetSiteCache();
      expect(await outreachSiteUrl()).toBe("https://now.example.net");
    } finally {
      globalThis.fetch = real;
      delete process.env.OUTREACH_SITE_URL;
      resetSiteCache();
    }
  });
});

describe("campaign updates", () => {
  it("a status-only update is a valid request (the expand step does this first)", async () => {
    const { setCampaign } = await import("./outreach.js");
    await expect(setCampaign("c1", { status: "expanding" })).resolves.toBeUndefined();
    await expect(setCampaign("c1", {}, { sent: 1 })).resolves.toBeUndefined();
  });
});

describe("unsubscribe tokens", () => {
  it("round-trip, and reject edits", async () => {
    const { readUnsubscribeToken, unsubscribeToken } = await import("./outreach.js");
    const t = await unsubscribeToken("u1", "c1");
    expect(await readUnsubscribeToken(t)).toEqual({ sub: "u1", campaignId: "c1" });
    const [p, s] = t.split(".");
    const forged = `${Buffer.from(JSON.stringify({ s: "someone-else", c: "c1" })).toString("base64url")}.${s}`;
    expect(await readUnsubscribeToken(forged)).toBeNull();
    expect(await readUnsubscribeToken(`${p}.x${s!.slice(1)}`)).toBeNull();
  });
});
