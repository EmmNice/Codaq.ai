// Calls to the school API (server or demo).
import { api } from "./api.js";

export const me = () => api("/api/school/me");
export const lookups = () => api("/api/school/lookups");
export const parentDashboard = (term) => api(`/api/parent/dashboard${term ? `?term=${term}` : ""}`);
export const scoreSheet = (classId, term) => api(`/api/teacher/classes/${classId}/scores?term=${term}`);
export const saveScores = (classId, term, entries) => api(`/api/teacher/classes/${classId}/scores`, { method: "PUT", body: { term, entries } });
export const publish = (classId, term) => api(`/api/admin/classes/${classId}/publish`, { method: "POST", body: { term } });
export const raiseInvoices = (body) => api("/api/admin/invoices", { method: "POST", body });
export const outstanding = (term) => api(`/api/admin/outstanding?term=${term}`).then((r) => r.invoices);
export const feeReminders = (term) => api("/api/admin/fee-reminders", { method: "POST", body: { term } });
export const announce = (body) => api("/api/admin/announcements", { method: "POST", body });
