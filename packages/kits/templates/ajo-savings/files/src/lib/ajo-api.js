// Calls to the savings-group API (server or demo).
import { api } from "./api.js";

export const myGroups = () => api("/api/groups").then((r) => r.groups);
export const createGroup = (body) => api("/api/groups", { method: "POST", body });
export const joinGroup = (body) => api("/api/groups/join", { method: "POST", body });
export const getGroup = (id) => api(`/api/groups/${id}`);
export const saveBank = (id, body) => api(`/api/groups/${id}/bank-account`, { method: "PUT", body });
export const startGroup = (id, order) => api(`/api/groups/${id}/start`, { method: "POST", body: { order } });
export const recordContribution = (id, body) => api(`/api/groups/${id}/contributions`, { method: "POST", body });
export const recordPayout = (id, body) => api(`/api/groups/${id}/payouts`, { method: "POST", body });
