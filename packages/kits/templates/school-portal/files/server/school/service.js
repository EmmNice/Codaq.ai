// School logic. Access rules (checked on every call):
//  - parents see only children whose guardian phone matches their signed-in phone, and only published results,
//  - teachers read and write scores only for classes assigned to their phone,
//  - the school admin (ADMIN_PHONES) manages everything.
import { randomUUID } from "node:crypto";
import { APP_NAME, CA_MAX, CURRENCY, CURRENT_TERM, EXAM_MAX, TERMS } from "../../src/config.js";
import { CLASSES, FEES, STUDENTS, SUBJECTS, TEACHERS } from "../../src/data/school.js";
import { checkScore, reportCard } from "../../shared/grades.js";
import { formatMoney } from "../../shared/money.js";
import { cleanText, normalizePhone } from "../../shared/validation.js";
import { HttpError } from "../lib/http.js";
import { nowIso, query, toInt, tx } from "../lib/sql.js";
import { notifyQuietly } from "../notify/index.js";

const validTerm = (t) => {
  if (!Object.prototype.hasOwnProperty.call(TERMS, t)) throw new HttpError(400, "INVALID_TERM", "Unknown term.");
  return t;
};

export async function seedSchool() {
  const [{ n }] = await query("SELECT count(*)::int AS n FROM classes");
  if (Number(n) > 0) return;
  for (const c of CLASSES) await query("INSERT INTO classes (id, name) VALUES ($1,$2) ON CONFLICT DO NOTHING", [c.id, c.name]);
  for (const s of SUBJECTS) await query("INSERT INTO subjects (id, name) VALUES ($1,$2) ON CONFLICT DO NOTHING", [s.id, s.name]);
  for (const t of TEACHERS) for (const c of t.classes) await query("INSERT INTO teacher_classes (phone, class_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [t.phone, c]);
  for (const s of STUDENTS) {
    await query("INSERT INTO students (id, admission_no, first_name, last_name, class_id, created_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING", [s.id, s.admissionNo, s.firstName, s.lastName, s.classId, nowIso()]);
    for (const g of s.guardians) await query("INSERT INTO student_guardians (student_id, phone) VALUES ($1,$2) ON CONFLICT DO NOTHING", [s.id, g]);
  }
}

const toStudent = (r) => ({ id: r.id, admissionNo: r.admission_no, firstName: r.first_name, lastName: r.last_name, classId: r.class_id, name: `${r.first_name} ${r.last_name}` });
const toInvoice = (r) => ({ id: r.id, studentId: r.student_id, term: r.term, description: r.description, amountMinor: toInt(r.amount_minor), paidMinor: toInt(r.paid_minor), balanceMinor: toInt(r.amount_minor) - toInt(r.paid_minor), status: r.status });

export async function lookups() {
  return { classes: await query("SELECT * FROM classes ORDER BY name"), subjects: await query("SELECT * FROM subjects ORDER BY name"), terms: TERMS, currentTerm: CURRENT_TERM, caMax: CA_MAX, examMax: EXAM_MAX };
}

/** What the signed-in person can do here, from their phone and role. */
export async function whoAmI(user) {
  const classes = user.phone ? (await query("SELECT class_id FROM teacher_classes WHERE phone = $1", [user.phone])).map((r) => r.class_id) : [];
  const [{ n }] = user.phone ? await query("SELECT count(*)::int AS n FROM student_guardians WHERE phone = $1", [user.phone]) : [{ n: 0 }];
  return { isAdmin: user.role === "admin", teacherClasses: classes, isParent: Number(n) > 0 };
}

// ── Parents ──────────────────────────────────────────────────────────────

async function childrenOf(user) {
  if (!user.phone) return [];
  return (await query("SELECT s.* FROM students s JOIN student_guardians g ON g.student_id = s.id WHERE g.phone = $1 ORDER BY s.first_name", [user.phone])).map(toStudent);
}

async function assertGuardian(studentId, user) {
  const ok = user.phone && (await query("SELECT 1 FROM student_guardians WHERE student_id = $1 AND phone = $2", [studentId, user.phone]))[0];
  if (!ok) throw new HttpError(404, "NOT_FOUND", "Student not found.");
}

async function cardFor(student, term) {
  const rows = (await query("SELECT subject_id, ca, exam FROM results WHERE student_id = $1 AND term = $2", [student.id, term])).map((r) => ({ subjectId: r.subject_id, ca: r.ca === null ? null : Number(r.ca), exam: r.exam === null ? null : Number(r.exam) }));
  return reportCard(rows, await query("SELECT * FROM subjects ORDER BY name"));
}

export async function parentDashboard(user, term = CURRENT_TERM) {
  validTerm(term);
  const children = await childrenOf(user);
  const out = [];
  for (const c of children) {
    const published = (await query("SELECT published_at FROM result_publications WHERE class_id = $1 AND term = $2", [c.classId, term]))[0];
    const invoices = (await query("SELECT * FROM invoices WHERE student_id = $1 ORDER BY created_at", [c.id])).map(toInvoice);
    out.push({ ...c, className: (await query("SELECT name FROM classes WHERE id = $1", [c.classId]))[0]?.name, results: published ? await cardFor(c, term) : null, invoices });
  }
  const classIds = [...new Set(children.map((c) => c.classId))];
  const news = await query("SELECT * FROM announcements WHERE class_id IS NULL OR class_id = ANY($1) ORDER BY created_at DESC LIMIT 20", [classIds]);
  return { term, children: out, announcements: news.map((a) => ({ id: a.id, title: a.title, body: a.body, classId: a.class_id, at: new Date(a.created_at).toISOString() })) };
}

/** Fee balance a parent pays online (only for their own child, only what's owed). */
export async function chargeForInvoice(invoiceId, user) {
  if (!user) throw new HttpError(401, "SIGN_IN_REQUIRED", "Please sign in.");
  const r = (await query("SELECT * FROM invoices WHERE id = $1", [invoiceId]))[0];
  if (!r) throw new HttpError(404, "NOT_FOUND", "Invoice not found.");
  await assertGuardian(r.student_id, user);
  const inv = toInvoice(r);
  if (inv.balanceMinor <= 0) throw new HttpError(409, "ALREADY_PAID", "This invoice is fully paid.");
  return { amountMinor: inv.balanceMinor, currency: CURRENCY, description: `${inv.description} (${TERMS[inv.term] ?? inv.term})`, phone: user.phone, email: user.email };
}

async function applyPayment(invoiceId, amountMinor, method, reference) {
  return tx(async (q) => {
    const added = await q("INSERT INTO invoice_payments (id, invoice_id, amount_minor, method, reference, created_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (reference) DO NOTHING RETURNING id", [randomUUID(), invoiceId, amountMinor, method, reference, nowIso()]);
    if (!added.length) return null;
    const rows = await q(
      "UPDATE invoices SET paid_minor = paid_minor + $2, status = CASE WHEN paid_minor + $2 >= amount_minor THEN 'paid' ELSE 'part_paid' END WHERE id = $1 AND paid_minor + $2 <= amount_minor RETURNING *",
      [invoiceId, amountMinor],
    );
    if (!rows.length) throw new HttpError(409, "OVERPAYMENT", "That's more than the balance.");
    return toInvoice(rows[0]);
  });
}

export async function onFeesPaid(payment) {
  if (payment.purpose !== "fees") return;
  const inv = await applyPayment(payment.purposeId, payment.amountMinor, "online", payment.reference).catch((e) => {
    if (e instanceof HttpError && e.code === "OVERPAYMENT") {
      console.log(JSON.stringify({ level: "warn", msg: "fee payment larger than balance: refund the difference", reference: payment.reference }));
      return null;
    }
    throw e;
  });
  if (inv && payment.customerPhone) await notifyQuietly({ to: payment.customerPhone, template: "payment_received", data: { amount: formatMoney(payment.amountMinor, payment.currency), purpose: inv.description, reference: payment.reference } });
}

// ── Teachers ─────────────────────────────────────────────────────────────

async function assertTeaches(classId, user) {
  if (user.role === "admin") return;
  const ok = user.phone && (await query("SELECT 1 FROM teacher_classes WHERE phone = $1 AND class_id = $2", [user.phone, classId]))[0];
  if (!ok) throw new HttpError(403, "NOT_YOUR_CLASS", "You don't teach this class.");
}

export async function scoreSheet(classId, term, user) {
  validTerm(term);
  await assertTeaches(classId, user);
  const students = (await query("SELECT * FROM students WHERE class_id = $1 ORDER BY last_name, first_name", [classId])).map(toStudent);
  const results = await query("SELECT r.* FROM results r JOIN students s ON s.id = r.student_id WHERE s.class_id = $1 AND r.term = $2", [classId, term]);
  const published = Boolean((await query("SELECT 1 FROM result_publications WHERE class_id = $1 AND term = $2", [classId, term]))[0]);
  return {
    classId,
    term,
    published,
    students: students.map((s) => ({ ...s, scores: Object.fromEntries(results.filter((r) => r.student_id === s.id).map((r) => [r.subject_id, { ca: r.ca === null ? null : Number(r.ca), exam: r.exam === null ? null : Number(r.exam) }])) })),
  };
}

/** Saves scores: [{ studentId, subjectId, ca, exam }]. Published results can't be changed by teachers. */
export async function saveScores(classId, term, entries, user) {
  validTerm(term);
  await assertTeaches(classId, user);
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > 1000) throw new HttpError(400, "VALIDATION_FAILED", "Nothing to save.");
  if (user.role !== "admin" && (await query("SELECT 1 FROM result_publications WHERE class_id = $1 AND term = $2", [classId, term]))[0]) throw new HttpError(409, "PUBLISHED", "These results are published. Ask the school admin to change them.");
  const inClass = new Set((await query("SELECT id FROM students WHERE class_id = $1", [classId])).map((r) => r.id));
  const subjects = new Set((await query("SELECT id FROM subjects")).map((r) => r.id));
  const clean = entries.map((e, i) => {
    if (!inClass.has(e?.studentId)) throw new HttpError(400, "VALIDATION_FAILED", `Row ${i + 1}: that student isn't in this class.`);
    if (!subjects.has(e?.subjectId)) throw new HttpError(400, "VALIDATION_FAILED", `Row ${i + 1}: unknown subject.`);
    try {
      return { ...e, ca: checkScore(e.ca, CA_MAX), exam: checkScore(e.exam, EXAM_MAX) };
    } catch (err) {
      throw new HttpError(400, "VALIDATION_FAILED", `Row ${i + 1}: ${err.message}`);
    }
  });
  await tx(async (q) => {
    for (const e of clean) {
      await q(
        `INSERT INTO results (student_id, term, subject_id, ca, exam, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (student_id, term, subject_id) DO UPDATE SET ca = EXCLUDED.ca, exam = EXCLUDED.exam, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
        [e.studentId, term, e.subjectId, e.ca, e.exam, user.id, nowIso()],
      );
    }
  });
  return scoreSheet(classId, term, user);
}

// ── Admin ────────────────────────────────────────────────────────────────

export async function publishResults(classId, term) {
  validTerm(term);
  const added = await query("INSERT INTO result_publications (class_id, term, published_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING class_id", [classId, term, nowIso()]);
  if (added.length) {
    const rows = await query("SELECT s.first_name, g.phone FROM students s JOIN student_guardians g ON g.student_id = s.id WHERE s.class_id = $1", [classId]);
    for (const r of rows) void notifyQuietly({ to: r.phone, template: "result_published", data: { student: r.first_name, term: TERMS[term] } });
  }
  return { published: true, newly: added.length > 0 };
}

export async function listStudents(classId) {
  const rows = classId ? await query("SELECT * FROM students WHERE class_id = $1 ORDER BY last_name", [classId]) : await query("SELECT * FROM students ORDER BY class_id, last_name");
  return rows.map(toStudent);
}

export async function addStudent(body) {
  const firstName = cleanText(body?.firstName, 60);
  const lastName = cleanText(body?.lastName, 60);
  const admissionNo = cleanText(body?.admissionNo, 40);
  const guardians = [...new Set((Array.isArray(body?.guardians) ? body.guardians : []).map((p) => normalizePhone(p)).filter(Boolean))].slice(0, 4);
  const problems = {};
  if (!firstName) problems.firstName = "Enter the first name.";
  if (!lastName) problems.lastName = "Enter the last name.";
  if (!admissionNo) problems.admissionNo = "Enter the admission number.";
  if (!(await query("SELECT 1 FROM classes WHERE id = $1", [body?.classId]))[0]) problems.classId = "Choose a class.";
  if (!guardians.length) problems.guardians = "Add at least one parent's phone number.";
  if (Object.keys(problems).length) throw new HttpError(400, "VALIDATION_FAILED", "Some details need attention.", problems);
  const id = randomUUID();
  try {
    await tx(async (q) => {
      await q("INSERT INTO students (id, admission_no, first_name, last_name, class_id, created_at) VALUES ($1,$2,$3,$4,$5,$6)", [id, admissionNo, firstName, lastName, body.classId, nowIso()]);
      for (const g of guardians) await q("INSERT INTO student_guardians (student_id, phone) VALUES ($1,$2)", [id, g]);
    });
  } catch (e) {
    if (e?.code === "23505") throw new HttpError(409, "DUPLICATE", "A student with that admission number exists.", { admissionNo: "Already used." });
    throw e;
  }
  return toStudent((await query("SELECT * FROM students WHERE id = $1", [id]))[0]);
}

export async function assignTeacher(body) {
  const phone = normalizePhone(body?.phone);
  if (!phone) throw new HttpError(400, "VALIDATION_FAILED", "Enter the teacher's phone number.");
  if (!(await query("SELECT 1 FROM classes WHERE id = $1", [body?.classId]))[0]) throw new HttpError(400, "VALIDATION_FAILED", "Choose a class.");
  if (body.remove) await query("DELETE FROM teacher_classes WHERE phone = $1 AND class_id = $2", [phone, body.classId]);
  else await query("INSERT INTO teacher_classes (phone, class_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [phone, body.classId]);
  return { assignments: await query("SELECT * FROM teacher_classes ORDER BY class_id") };
}

/** One invoice per student in a class (skips students who already have it). */
export async function raiseInvoices(body) {
  const term = validTerm(body?.term ?? CURRENT_TERM);
  const description = cleanText(body?.description ?? "School fees", 80);
  const amount = Number(body?.amountMinor ?? FEES[body?.classId]);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new HttpError(400, "VALIDATION_FAILED", "Enter the fee amount.");
  const students = await listStudents(body?.classId);
  if (!students.length) throw new HttpError(400, "VALIDATION_FAILED", "No students in that class.");
  let created = 0;
  for (const s of students) {
    const rows = await query("INSERT INTO invoices (id, student_id, term, description, amount_minor, status, created_at) VALUES ($1,$2,$3,$4,$5,'unpaid',$6) ON CONFLICT DO NOTHING RETURNING id", [randomUUID(), s.id, term, description, amount, nowIso()]);
    created += rows.length;
  }
  return { created, skipped: students.length - created };
}

export async function recordOfflinePayment(invoiceId, body) {
  const amount = Number(body?.amountMinor);
  const reference = cleanText(body?.reference, 60);
  if (!Number.isSafeInteger(amount) || amount <= 0 || !reference) throw new HttpError(400, "VALIDATION_FAILED", "Enter the amount and the bank/teller reference.");
  const inv = await applyPayment(invoiceId, amount, body?.method === "cash" ? "cash" : "bank", `manual:${reference}`);
  if (!inv) throw new HttpError(409, "DUPLICATE", "That reference was already recorded.");
  return { invoice: inv };
}

export async function outstanding(term = CURRENT_TERM) {
  validTerm(term);
  const rows = await query(
    `SELECT i.*, s.first_name, s.last_name, s.class_id FROM invoices i JOIN students s ON s.id = i.student_id
     WHERE i.term = $1 AND i.paid_minor < i.amount_minor ORDER BY s.class_id, s.last_name`,
    [term],
  );
  return rows.map((r) => ({ ...toInvoice(r), student: `${r.first_name} ${r.last_name}`, classId: r.class_id }));
}

export async function sendFeeReminders(term = CURRENT_TERM) {
  let sent = 0;
  for (const inv of await outstanding(term)) {
    for (const g of await query("SELECT phone FROM student_guardians WHERE student_id = $1", [inv.studentId])) {
      await notifyQuietly({ to: g.phone, template: "fee_reminder", data: { student: inv.student.split(" ")[0], term: TERMS[term], amount: formatMoney(inv.balanceMinor, CURRENCY), link: `${process.env.PUBLIC_APP_URL ?? ""}/` } });
      sent++;
    }
  }
  return { sent, app: APP_NAME };
}

export async function announce(body) {
  const title = cleanText(body?.title, 120);
  const text = cleanText(body?.body, 2000);
  if (!title || !text) throw new HttpError(400, "VALIDATION_FAILED", "Enter a title and a message.");
  const classId = body?.classId || null;
  if (classId && !(await query("SELECT 1 FROM classes WHERE id = $1", [classId]))[0]) throw new HttpError(400, "VALIDATION_FAILED", "Unknown class.");
  await query("INSERT INTO announcements (id, title, body, class_id, created_at) VALUES ($1,$2,$3,$4,$5)", [randomUUID(), title, text, classId, nowIso()]);
  return { ok: true };
}
