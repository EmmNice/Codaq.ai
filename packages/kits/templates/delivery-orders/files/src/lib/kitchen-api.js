// Calls to the ordering API (server or demo).
import { api } from "./api.js";

export const getMenu = () => api("/api/menu");
export const placeOrder = (body) => api("/api/orders", { method: "POST", body });
export const track = (code, phone) => api(`/api/orders/track?code=${encodeURIComponent(code)}&phone=${encodeURIComponent(phone)}`).then((r) => r.order);
export const kitchenBoard = () => api("/api/kitchen/orders");
export const kitchenMove = (id, body) => api(`/api/kitchen/orders/${id}`, { method: "PATCH", body }).then((r) => r.order);
export const setAvailable = (itemId, available) => api(`/api/kitchen/menu/${itemId}`, { method: "PUT", body: { available } });
export const myDeliveries = () => api("/api/rider/deliveries").then((r) => r.orders);
export const delivered = (id, code) => api(`/api/rider/deliveries/${id}/delivered`, { method: "POST", body: { code } }).then((r) => r.order);
