// Calls to the booking API (server or demo).
import { api } from "./api.js";

export const getCatalog = () => api("/api/booking/catalog");
export const getTimes = (serviceId, date, staffId) => api(`/api/booking/availability?serviceId=${encodeURIComponent(serviceId)}&date=${date}${staffId ? `&staffId=${encodeURIComponent(staffId)}` : ""}`).then((r) => r.times);
export const book = (body) => api("/api/bookings", { method: "POST", body }).then((r) => r.booking);
export const lookup = (code, phone) => api(`/api/bookings/lookup?code=${encodeURIComponent(code)}&phone=${encodeURIComponent(phone)}`).then((r) => r.booking);
export const cancel = (code, phone) => api("/api/bookings/cancel", { method: "POST", body: { code, phone } }).then((r) => r.booking);
export const staffSchedule = (date) => api(`/api/staff/schedule?date=${date}`).then((r) => r.bookings);
export const setBookingStatus = (id, status) => api(`/api/staff/bookings/${id}`, { method: "PATCH", body: { status } }).then((r) => r.booking);
