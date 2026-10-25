import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ASSEMBLED, baseUrl, call } from "./helpers";

const T = `${ASSEMBLED}ajo-savings/`;
Object.assign(process.env, { NOTIFY_PROVIDER: "console", EMAIL_PROVIDER: "console", OTP_SECRET: "x".repeat(40), PUBLIC_APP_URL: "https://ajo.example" });
delete process.env.PAYSTACK_SECRET_KEY;
const { start } = await import(`${T}server/index.js`);
const { PROVIDERS } = await import(`${T}server/notify/providers.js`);
const svc = await import(`${T}server/ajo/service.js`);
const rules = await import(`${T}shared/ajo-rules.js`);
const sql = await import(`${T}server/lib/sql.js`);
let server: Server;
let base: string;
let n = 0;
const ip = () => ({ "x-forwarded-for": `10.4.0.${++n}` });
async function signIn(phone: string) {
  const h = ip();
  const r = await call(base, "/api/auth/code", { body: { phone }, headers: h });
  const code = /(\d{6})/.exec(PROVIDERS.console.outbox.at(-1).text)![1];
  const v = (await call(base, "/api/auth/verify", { body: { challengeId: r.body.challengeId, code }, headers: h })).body;
  return { token: v.token as string, id: v.user.id as string };
}
const today = () => new Date(Date.now() + 3600_000).toISOString().slice(0, 10);
let org: { token: string; id: string };
let a: { token: string; id: string };
let b: { token: string; id: string };
let outsider: { token: string; id: string };
let groupId = "";
let invite = "";

async function pay(token: string, round: number) {
  const c = await call(base, "/api/payments/checkout", { body: { purpose: "contribution", purposeId: `${groupId}.${round}` }, token, headers: ip() });
  if (c.status !== 200) return c;
  await fetch(`${base}/api/payments/test-checkout/${c.body.reference}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "outcome=success", redirect: "manual" });
  return call(base, `/api/payments/${c.body.reference}`);
}
const detail = (u = org) => call(base, `/api/groups/${groupId}`, { token: u.token }).then((r) => r.body);

beforeAll(async () => {
  server = await start({ port: 0 });
  base = baseUrl(server);
  [org, a, b, outsider] = [await signIn("08000000000"), await signIn("08011111111"), await signIn("08022222222"), await signIn("08099999999")];
});
afterAll(() => server?.close());

describe("ajo rules", () => {
  it("payouts, due dates and the fair draw", () => {
    expect(rules.payoutAmount(500_000, 4)).toBe(2_000_000);
    expect(rules.payoutAmount(500_000, 4, 100)).toBe(1_980_000);
    expect(rules.dueDate("2026-01-31", "monthly", 2, [{ id: "monthly", months: 1 }])).toBe("2026-02-28");
    expect(rules.dueDate("2026-11-02", "weekly", 3, [{ id: "weekly", days: 7 }])).toBe("2026-11-16");
    const order = rules.drawOrder(["a", "b", "c", "d"]);
    expect([...order].sort()).toEqual(["a", "b", "c", "d"]);
  });
});

describe("savings group server", () => {
  it("creates a group with validation and lets members join by invite code", async () => {
    const bad = await call(base, "/api/groups", { body: { name: "x", contributionMinor: 5, frequency: "hourly", startDate: "2020-01-01", membersMax: 99, displayName: "" }, token: org.token });
    expect(Object.keys(bad.body.details).sort()).toEqual(["contributionMinor", "displayName", "frequency", "membersMax", "name", "startDate"]);
    const g = await call(base, "/api/groups", { body: { name: "Ogba market women", contributionMinor: 500_000, frequency: "weekly", startDate: today(), membersMax: 3, displayName: "Mama Ngozi" }, token: org.token });
    groupId = g.body.group.id;
    invite = g.body.group.inviteCode;
    expect(invite).toMatch(/^[A-Z2-9]{8}$/);
    expect((await call(base, "/api/groups/join", { body: { inviteCode: "WRONG123", displayName: "Bisi" }, token: a.token })).status).toBe(404);
    expect((await call(base, "/api/groups/join", { body: { inviteCode: invite, displayName: "Bisi" }, token: a.token })).status).toBe(200);
    expect((await call(base, "/api/groups/join", { body: { inviteCode: invite.toLowerCase(), displayName: "Kemi" }, token: b.token })).status).toBe(200);
    expect((await call(base, "/api/groups/join", { body: { inviteCode: invite, displayName: "Late" }, token: outsider.token })).body.error).toBe("GROUP_FULL");
  });
  it("hides the group from non-members and the invite code from members", async () => {
    expect((await call(base, `/api/groups/${groupId}`, { token: outsider.token })).status).toBe(404);
    expect((await detail(a)).group.inviteCode).toBeUndefined();
    expect((await call(base, `/api/groups/${groupId}/start`, { body: {}, token: a.token })).status).toBe(403);
  });
  it("validates bank accounts with the NUBAN check digit and keeps them private", async () => {
    const bad = await call(base, `/api/groups/${groupId}/bank-account`, { method: "PUT", body: { bankCode: "011", accountNumber: "0000014578", accountName: "Bisi A" }, token: a.token });
    expect(bad.body.details.accountNumber).toMatch(/isn't valid/);
    for (const u of [org, a, b]) await call(base, `/api/groups/${groupId}/bank-account`, { method: "PUT", body: { bankCode: "011", accountNumber: "0000014579", accountName: "Member" }, token: u.token });
    const asB = await detail(b);
    expect(asB.members.find((m: { userId: string }) => m.userId === a.id).bank).toBeUndefined();
    expect((await detail(org)).members.find((m: { userId: string }) => m.userId === a.id).bank.accountNumber).toBe("0000014579");
  });
  it("starts with a given order; members pay once per round; payout waits for everyone", async () => {
    const s = await call(base, `/api/groups/${groupId}/start`, { body: { order: [a.id, org.id, b.id] }, token: org.token });
    expect(s.body.current).toMatchObject({ round: 1, recipient: a.id, payoutMinor: 1_500_000 });
    expect((await call(base, `/api/groups/${groupId}/start`, { body: {}, token: org.token })).body.error).toBe("ALREADY_STARTED");
    expect((await pay(a.token, 1)).body.status).toBe("success");
    expect((await pay(a.token, 1)).body.error).toBe("ALREADY_PAID");
    expect((await pay(outsider.token, 1)).status).toBe(404);
    expect((await pay(b.token, 2)).body.error).toBe("NOT_PAYABLE");
    expect((await call(base, `/api/groups/${groupId}/payouts`, { body: { reference: "TRF-1" }, token: org.token })).body.error).toBe("ROUND_NOT_COMPLETE");
    const cash = await call(base, `/api/groups/${groupId}/contributions`, { body: { userId: b.id, method: "cash" }, token: org.token });
    expect(cash.body.current.paid).toContain(b.id);
    expect((await call(base, `/api/groups/${groupId}/contributions`, { body: { userId: b.id, method: "cash" }, token: org.token })).body.error).toBe("ALREADY_PAID");
    expect((await call(base, `/api/groups/${groupId}/contributions`, { body: { userId: org.id, method: "cash" }, token: a.token })).status).toBe(403);
    await call(base, `/api/groups/${groupId}/contributions`, { body: { userId: org.id, method: "transfer", reference: "x" }, token: org.token });
    expect((await call(base, `/api/groups/${groupId}/payouts`, { body: { reference: "TRF-1" }, token: a.token })).status).toBe(403);
    const results = await Promise.all([1, 2, 3].map(() => call(base, `/api/groups/${groupId}/payouts`, { body: { reference: "TRF-1" }, token: org.token })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const d = await detail(org);
    expect(d.current.round).toBe(2);
    expect(d.payouts).toEqual([expect.objectContaining({ round: 1, userId: a.id, amountMinor: 1_500_000, reference: "TRF-1" })]);
    expect(d.ledger).toEqual({ collectedMinor: 1_500_000, paidOutMinor: 1_500_000, heldMinor: 0 });
  });
  it("finishes after the last round", async () => {
    for (const round of [2, 3]) {
      for (const u of [org, a, b]) await call(base, `/api/groups/${groupId}/contributions`, { body: { userId: u.id, method: "cash" }, token: org.token });
      await call(base, `/api/groups/${groupId}/payouts`, { body: { reference: `TRF-${round}` }, token: org.token });
    }
    const d = await detail(org);
    expect(d.group.status).toBe("completed");
    expect(d.payouts.map((p: { userId: string }) => p.userId)).toEqual([a.id, org.id, b.id]);
  });
  it("sends one reminder per unpaid member per round", async () => {
    const g = await call(base, "/api/groups", { body: { name: "Staff coop", contributionMinor: 1_000_000, frequency: "monthly", startDate: today(), membersMax: 2, displayName: "Org" }, token: org.token });
    await call(base, "/api/groups/join", { body: { inviteCode: g.body.group.inviteCode, displayName: "Bisi" }, token: a.token });
    await call(base, `/api/groups/${g.body.group.id}/start`, { body: { order: "joined" }, token: org.token });
    const before = PROVIDERS.console.outbox.length;
    await svc.sendReminders();
    await svc.sendReminders();
    expect(PROVIDERS.console.outbox.slice(before).filter((m: { text: string }) => /Staff coop/.test(m.text))).toHaveLength(2);
    const [{ c }] = await sql.query("SELECT count(*)::int AS c FROM ajo_reminders");
    expect(Number(c)).toBe(2);
  });
});
