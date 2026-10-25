// Demo backend for previews: sample school data, with the same access rules as the server.
import { CA_MAX, CURRENCY, CURRENT_TERM, EXAM_MAX, TERMS } from "../config.js";
import { CLASSES, FEES, STUDENTS, SUBJECTS, TEACHERS } from "../data/school.js";
import { checkScore, reportCard } from "../../shared/grades.js";
import { registerAuthDemo } from "../lib/auth-demo.js";
import { demoError, demoRoute, demoTable } from "../lib/demo.js";
import { registerPaymentDemo } from "../lib/payments-demo.js";

const SAMPLE = { maths: [32, 48], english: [30, 41], "basic-science": [35, 50], civic: [28, 39] };

export function registerDemo() {
  const auth = registerAuthDemo({ adminPhones: ["+2348000000000"] });
  const results = demoTable("results", STUDENTS.filter((s) => s.classId === "jss1a").flatMap((s, i) => SUBJECTS.map((sub) => ({ id: `${s.id}|${CURRENT_TERM}|${sub.id}`, studentId: s.id, term: CURRENT_TERM, subjectId: sub.id, ca: SAMPLE[sub.id][0] - i * 3, exam: SAMPLE[sub.id][1] - i * 5 }))));
  const published = demoTable("published", [{ id: `jss1a|${CURRENT_TERM}` }]);
  const invoices = demoTable("invoices", STUDENTS.map((s) => ({ id: `inv-${s.id}`, studentId: s.id, term: CURRENT_TERM, description: "School fees", amountMinor: FEES[s.classId], paidMinor: s.id === "st-001" ? 8_500_000 : 0 })));
  const news = demoTable("news", [{ id: "n1", title: "Inter-house sports, Friday 14 November", body: "Pupils come in house colours. Parents are welcome from 9am.", classId: null, at: new Date().toISOString() }]);
  const user = (token) => {
    const u = auth.userFor(token);
    if (!u) throw demoError(401, "SIGN_IN_REQUIRED", "Please sign in.");
    return u;
  };
  const admin = (token) => {
    const u = user(token);
    if (u.role !== "admin") throw demoError(403, "FORBIDDEN", "You don't have access to this.");
    return u;
  };
  const teaches = (u, classId) => u.role === "admin" || TEACHERS.some((t) => t.phone === u.phone && t.classes.includes(classId));
  const view = (i) => ({ ...i, balanceMinor: i.amountMinor - i.paidMinor, status: i.paidMinor >= i.amountMinor ? "paid" : i.paidMinor ? "part_paid" : "unpaid" });
  const card = (s, term) => reportCard(results.find((r) => r.studentId === s.id && r.term === term), SUBJECTS);

  demoRoute("GET", "/api/school/lookups", ({ token }) => (user(token), { classes: CLASSES, subjects: SUBJECTS, terms: TERMS, currentTerm: CURRENT_TERM, caMax: CA_MAX, examMax: EXAM_MAX }));
  demoRoute("GET", "/api/school/me", ({ token }) => {
    const u = user(token);
    return { isAdmin: u.role === "admin", teacherClasses: TEACHERS.find((t) => t.phone === u.phone)?.classes ?? [], isParent: STUDENTS.some((s) => s.guardians.includes(u.phone)) };
  });
  demoRoute("GET", "/api/parent/dashboard", ({ token, query }) => {
    const u = user(token);
    const term = query.term || CURRENT_TERM;
    const kids = STUDENTS.filter((s) => s.guardians.includes(u.phone));
    return {
      term,
      children: kids.map((s) => ({ ...s, name: `${s.firstName} ${s.lastName}`, className: CLASSES.find((c) => c.id === s.classId)?.name, results: published.get(`${s.classId}|${term}`) ? card(s, term) : null, invoices: invoices.find((i) => i.studentId === s.id).map(view) })),
      announcements: news.find((n) => !n.classId || kids.some((k) => k.classId === n.classId)),
    };
  });
  demoRoute("GET", "/api/teacher/classes/:classId/scores", ({ token, params, query }) => {
    const u = user(token);
    if (!teaches(u, params.classId)) throw demoError(403, "NOT_YOUR_CLASS", "You don't teach this class.");
    const term = query.term || CURRENT_TERM;
    return {
      classId: params.classId,
      term,
      published: Boolean(published.get(`${params.classId}|${term}`)),
      students: STUDENTS.filter((s) => s.classId === params.classId).map((s) => ({ ...s, name: `${s.firstName} ${s.lastName}`, scores: Object.fromEntries(results.find((r) => r.studentId === s.id && r.term === term).map((r) => [r.subjectId, { ca: r.ca, exam: r.exam }])) })),
    };
  });
  demoRoute("PUT", "/api/teacher/classes/:classId/scores", ({ token, params, body }) => {
    const u = user(token);
    if (!teaches(u, params.classId)) throw demoError(403, "NOT_YOUR_CLASS", "You don't teach this class.");
    if (u.role !== "admin" && published.get(`${params.classId}|${body.term}`)) throw demoError(409, "PUBLISHED", "These results are published. Ask the school admin to change them.");
    for (const e of body.entries ?? []) {
      let ca;
      let exam;
      try {
        ca = checkScore(e.ca, CA_MAX);
        exam = checkScore(e.exam, EXAM_MAX);
      } catch (err) {
        throw demoError(400, "VALIDATION_FAILED", err.message);
      }
      const id = `${e.studentId}|${body.term}|${e.subjectId}`;
      if (results.get(id)) results.update(id, { ca, exam });
      else results.insert({ id, studentId: e.studentId, term: body.term, subjectId: e.subjectId, ca, exam });
    }
    return demoRequestSheet(params.classId, body.term);
  });
  const demoRequestSheet = (classId, term) => ({
    classId,
    term,
    published: Boolean(published.get(`${classId}|${term}`)),
    students: STUDENTS.filter((s) => s.classId === classId).map((s) => ({ ...s, name: `${s.firstName} ${s.lastName}`, scores: Object.fromEntries(results.find((r) => r.studentId === s.id && r.term === term).map((r) => [r.subjectId, { ca: r.ca, exam: r.exam }])) })),
  });
  demoRoute("POST", "/api/admin/classes/:classId/publish", ({ token, params, body }) => {
    admin(token);
    const id = `${params.classId}|${body.term}`;
    if (!published.get(id)) published.insert({ id });
    return { published: true };
  });
  demoRoute("POST", "/api/admin/invoices", ({ token, body }) => {
    admin(token);
    let created = 0;
    const kids = STUDENTS.filter((s) => s.classId === body.classId);
    for (const s of kids) if (!invoices.find((i) => i.studentId === s.id && i.term === body.term && i.description === body.description).length) (invoices.insert({ id: crypto.randomUUID(), studentId: s.id, term: body.term, description: body.description, amountMinor: body.amountMinor, paidMinor: 0 }), created++);
    return { created, skipped: kids.length - created };
  });
  demoRoute("GET", "/api/admin/outstanding", ({ token, query }) => {
    admin(token);
    return { invoices: invoices.find((i) => i.term === query.term && i.paidMinor < i.amountMinor).map((i) => { const s = STUDENTS.find((x) => x.id === i.studentId); return { ...view(i), student: `${s.firstName} ${s.lastName}`, classId: s.classId }; }) };
  });
  demoRoute("POST", "/api/admin/fee-reminders", ({ token }) => (admin(token), { sent: invoices.find((i) => i.paidMinor < i.amountMinor).length }));
  demoRoute("POST", "/api/admin/announcements", ({ token, body }) => {
    admin(token);
    if (!body.title || !body.body) throw demoError(400, "VALIDATION_FAILED", "Enter a title and a message.");
    news.insert({ id: crypto.randomUUID(), title: body.title, body: body.body, classId: body.classId || null, at: new Date().toISOString() });
    return { ok: true };
  });
  registerPaymentDemo({
    resolveCharge: ({ purposeId, token }) => {
      const u = user(token);
      const i = invoices.get(purposeId);
      const s = i && STUDENTS.find((x) => x.id === i.studentId);
      if (!i || !s.guardians.includes(u.phone)) throw demoError(404, "NOT_FOUND", "Invoice not found.");
      if (i.paidMinor >= i.amountMinor) throw demoError(409, "ALREADY_PAID", "This invoice is fully paid.");
      return { amountMinor: i.amountMinor - i.paidMinor, currency: CURRENCY, description: `School fees: ${s.firstName}` };
    },
    onPaid: (p) => invoices.update(p.purposeId, (i) => ({ paidMinor: i.paidMinor + p.amountMinor })),
  });
}
