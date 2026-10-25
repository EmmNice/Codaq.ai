import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ASSEMBLED, baseUrl, call } from "./helpers";

const T = `${ASSEMBLED}school-portal/`;
Object.assign(process.env, { NOTIFY_PROVIDER: "console", EMAIL_PROVIDER: "console", ADMIN_PHONES: "+2348000000000", OTP_SECRET: "x".repeat(40), PUBLIC_APP_URL: "https://school.example" });
delete process.env.PAYSTACK_SECRET_KEY;
const { start } = await import(`${T}server/index.js`);
const { PROVIDERS } = await import(`${T}server/notify/providers.js`);
const grades = await import(`${T}shared/grades.js`);
let server: Server;
let base: string;
let n = 0;
const ip = () => ({ "x-forwarded-for": `10.5.0.${++n}` });
async function signIn(phone: string) {
  const h = ip();
  const r = await call(base, "/api/auth/code", { body: { phone }, headers: h });
  const code = /(\d{6})/.exec(PROVIDERS.console.outbox.at(-1).text)![1];
  return (await call(base, "/api/auth/verify", { body: { challengeId: r.body.challengeId, code }, headers: h })).body.token as string;
}
const TERM = "2026-1";
let office: string, teacher1: string, teacher2: string, parent: string, otherParent: string, stranger: string;

beforeAll(async () => {
  server = await start({ port: 0 });
  base = baseUrl(server);
  [office, teacher1, teacher2, parent, otherParent, stranger] = await Promise.all(["08000000000", "08011111111", "08022222222", "08033333333", "08044444444", "08099999999"].map(signIn));
});
afterAll(() => server?.close());

describe("grades", () => {
  it("WAEC-style scale and report card average", () => {
    expect(grades.grade(75).grade).toBe("A1");
    expect(grades.grade(74).grade).toBe("B2");
    expect(grades.grade(39).grade).toBe("F9");
    expect(() => grades.checkScore(41, 40)).toThrow();
    expect(grades.checkScore("", 40)).toBeNull();
    const card = grades.reportCard([{ subjectId: "a", ca: 30, exam: 50 }, { subjectId: "b", ca: 20, exam: null }], [{ id: "a", name: "A" }, { id: "b", name: "B" }]);
    expect(card.lines[0]).toMatchObject({ total: 80, grade: "A1" });
    expect(card.lines[1].total).toBeNull();
    expect(card.average).toBe(80);
  });
});

describe("school portal server", () => {
  it("knows each person's role from their phone number", async () => {
    expect((await call(base, "/api/school/me", { token: parent })).body).toMatchObject({ isParent: true, isAdmin: false, teacherClasses: [] });
    expect((await call(base, "/api/school/me", { token: teacher1 })).body.teacherClasses).toEqual(["jss1a"]);
    expect((await call(base, "/api/school/me", { token: office })).body.isAdmin).toBe(true);
    expect((await call(base, "/api/school/me", { token: stranger })).body).toMatchObject({ isParent: false, teacherClasses: [] });
  });
  it("teachers enter scores only for their own classes, within the limits", async () => {
    const sheet = await call(base, `/api/teacher/classes/jss1a/scores?term=${TERM}`, { token: teacher1 });
    expect(sheet.body.students).toHaveLength(3);
    expect((await call(base, `/api/teacher/classes/jss1a/scores?term=${TERM}`, { token: teacher2 })).status).toBe(403);
    expect((await call(base, `/api/teacher/classes/jss1a/scores?term=${TERM}`, { token: parent })).status).toBe(403);
    const bad = await call(base, "/api/teacher/classes/jss1a/scores", { method: "PUT", body: { term: TERM, entries: [{ studentId: "st-001", subjectId: "maths", ca: 45, exam: 50 }] }, token: teacher1 });
    expect(bad.body.message).toMatch(/0 to 40/);
    const wrongClass = await call(base, "/api/teacher/classes/jss1a/scores", { method: "PUT", body: { term: TERM, entries: [{ studentId: "st-004", subjectId: "maths", ca: 30, exam: 50 }] }, token: teacher1 });
    expect(wrongClass.status).toBe(400);
    const ok = await call(base, "/api/teacher/classes/jss1a/scores", { method: "PUT", body: { term: TERM, entries: [{ studentId: "st-001", subjectId: "maths", ca: 35, exam: 52 }, { studentId: "st-002", subjectId: "maths", ca: 30, exam: null }] }, token: teacher1 });
    expect(ok.body.students.find((s: { id: string }) => s.id === "st-001").scores.maths).toEqual({ ca: 35, exam: 52 });
  });
  it("parents see only their own children, and results only after publication", async () => {
    const d = (await call(base, "/api/parent/dashboard", { token: parent })).body;
    expect(d.children.map((c: { id: string }) => c.id).sort()).toEqual(["st-001", "st-004"]);
    expect(d.children[0].results).toBeNull();
    expect((await call(base, "/api/parent/dashboard", { token: stranger })).body.children).toEqual([]);
    expect((await call(base, `/api/admin/classes/jss1a/publish`, { body: { term: TERM }, token: teacher1 })).status).toBe(403);
    const before = PROVIDERS.console.outbox.length;
    await call(base, "/api/admin/classes/jss1a/publish", { body: { term: TERM }, token: office });
    expect(PROVIDERS.console.outbox.length - before).toBe(3); // one SMS per JSS 1A guardian
    const after = (await call(base, "/api/parent/dashboard", { token: parent })).body;
    const tolu = after.children.find((c: { id: string }) => c.id === "st-001");
    expect(tolu.results.lines.find((l: { subjectId: string }) => l.subjectId === "maths")).toMatchObject({ total: 87, grade: "A1" });
    expect(after.children.find((c: { id: string }) => c.id === "st-004").results).toBeNull();
    // Teachers can't change published results.
    expect((await call(base, "/api/teacher/classes/jss1a/scores", { method: "PUT", body: { term: TERM, entries: [{ studentId: "st-001", subjectId: "maths", ca: 40, exam: 60 }] }, token: teacher1 })).body.error).toBe("PUBLISHED");
  });
  it("raises fees once per student; parents pay only their own child's balance", async () => {
    const r1 = await call(base, "/api/admin/invoices", { body: { classId: "jss1a", term: TERM, description: "School fees" }, token: office });
    expect(r1.body).toEqual({ created: 3, skipped: 0 });
    expect((await call(base, "/api/admin/invoices", { body: { classId: "jss1a", term: TERM, description: "School fees" }, token: office })).body).toEqual({ created: 0, skipped: 3 });
    const d = (await call(base, "/api/parent/dashboard", { token: parent })).body;
    const inv = d.children.find((c: { id: string }) => c.id === "st-001").invoices[0];
    expect(inv.balanceMinor).toBe(18_500_000);
    // Another parent can't pay (or see) this invoice.
    expect((await call(base, "/api/payments/checkout", { body: { purpose: "fees", purposeId: inv.id }, token: otherParent, headers: ip() })).status).toBe(404);
    // A teller payment recorded by the office, then the rest online.
    expect((await call(base, `/api/admin/invoices/${inv.id}/payments`, { body: { amountMinor: 8_500_000, reference: "TELLER-551", method: "bank" }, token: office })).body.invoice.balanceMinor).toBe(10_000_000);
    expect((await call(base, `/api/admin/invoices/${inv.id}/payments`, { body: { amountMinor: 1, reference: "TELLER-551" }, token: office })).body.error).toBe("DUPLICATE");
    const c = await call(base, "/api/payments/checkout", { body: { purpose: "fees", purposeId: inv.id }, token: parent, headers: ip() });
    await fetch(`${base}/api/payments/test-checkout/${c.body.reference}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "outcome=success", redirect: "manual" });
    expect((await call(base, `/api/payments/${c.body.reference}`)).body).toMatchObject({ status: "success", amountMinor: 10_000_000 });
    const paid = (await call(base, "/api/parent/dashboard", { token: parent })).body.children.find((x: { id: string }) => x.id === "st-001").invoices[0];
    expect(paid).toMatchObject({ balanceMinor: 0, status: "paid" });
    expect((await call(base, "/api/payments/checkout", { body: { purpose: "fees", purposeId: inv.id }, token: parent, headers: ip() })).body.error).toBe("ALREADY_PAID");
  });
  it("lists outstanding fees, texts reminders and posts announcements (office only)", async () => {
    const owing = (await call(base, `/api/admin/outstanding?term=${TERM}`, { token: office })).body.invoices;
    expect(owing.map((i: { studentId: string }) => i.studentId).sort()).toEqual(["st-002", "st-003"]);
    expect((await call(base, "/api/admin/outstanding", { token: teacher1 })).status).toBe(403);
    expect((await call(base, "/api/admin/fee-reminders", { body: { term: TERM }, token: office })).body.sent).toBe(2);
    await call(base, "/api/admin/announcements", { body: { title: "PTA meeting", body: "Saturday 10am in the hall." }, token: office });
    expect((await call(base, "/api/parent/dashboard", { token: parent })).body.announcements[0].title).toBe("PTA meeting");
  });
  it("adds students with parents' numbers (office only)", async () => {
    const r = await call(base, "/api/admin/students", { body: { firstName: "Ada", lastName: "Nwosu", admissionNo: "BFA/2026/010", classId: "jss1a", guardians: ["0807 777 7777"] }, token: office });
    expect(r.body.student.name).toBe("Ada Nwosu");
    expect((await call(base, "/api/admin/students", { body: { firstName: "X", lastName: "Y", admissionNo: "BFA/2026/010", classId: "jss1a", guardians: ["08077777777"] }, token: office })).status).toBe(409);
    expect((await call(base, "/api/admin/students", { body: {}, token: teacher1 })).status).toBe(403);
  });
});
