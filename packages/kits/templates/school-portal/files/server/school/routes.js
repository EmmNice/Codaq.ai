// School API. Parents, teachers and the admin each get only their part (checked in service.js).
import { currentUser, requireAdmin, requireUser } from "../auth/sessions.js";
import { HttpError } from "../lib/http.js";
import * as school from "./service.js";

const CLASS = /^[\w-]{1,40}$/;
const classParam = (v) => {
  if (!CLASS.test(String(v ?? ""))) throw new HttpError(400, "VALIDATION_FAILED", "Choose a class.");
  return v;
};

export function registerSchoolRoutes(app) {
  app.get("/api/school/lookups", requireUser, async () => school.lookups());
  app.get("/api/school/me", requireUser, async (req) => school.whoAmI(await currentUser(req)));
  app.get("/api/parent/dashboard", requireUser, async (req) => school.parentDashboard(await currentUser(req), req.query.term));

  app.get("/api/teacher/classes/:classId/scores", requireUser, async (req) => school.scoreSheet(classParam(req.params.classId), req.query.term, await currentUser(req)));
  app.put("/api/teacher/classes/:classId/scores", requireUser, async (req) => school.saveScores(classParam(req.params.classId), req.body?.term, req.body?.entries, await currentUser(req)));

  app.get("/api/admin/students", requireAdmin, async (req) => ({ students: await school.listStudents(req.query.classId ? classParam(req.query.classId) : undefined) }));
  app.post("/api/admin/students", requireAdmin, async (req) => ({ student: await school.addStudent(req.body) }));
  app.put("/api/admin/teachers", requireAdmin, async (req) => school.assignTeacher(req.body));
  app.post("/api/admin/classes/:classId/publish", requireAdmin, async (req) => school.publishResults(classParam(req.params.classId), req.body?.term));
  app.post("/api/admin/invoices", requireAdmin, async (req) => school.raiseInvoices({ ...req.body, classId: classParam(req.body?.classId) }));
  app.post("/api/admin/invoices/:id/payments", requireAdmin, async (req) => school.recordOfflinePayment(req.params.id, req.body));
  app.get("/api/admin/outstanding", requireAdmin, async (req) => ({ invoices: await school.outstanding(req.query.term) }));
  app.post("/api/admin/fee-reminders", requireAdmin, async (req) => school.sendFeeReminders(req.body?.term));
  app.post("/api/admin/announcements", requireAdmin, async (req) => school.announce(req.body));
}
