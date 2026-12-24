// Calls to the store's API (server or demo).
import { api } from "./api.js";

export const getProducts = () => api("/api/products").then((r) => r.products);
export const placeOrder = (order) => api("/api/orders", { method: "POST", body: order }).then((r) => r.order);
export const trackOrder = (code, phone) => api(`/api/orders/track?code=${encodeURIComponent(code)}&phone=${encodeURIComponent(phone)}`).then((r) => r.order);
export const adminOrders = (status) => api(`/api/admin/orders${status ? `?status=${status}` : ""}`).then((r) => r.orders);
export const moveOrder = (id, status) => api(`/api/admin/orders/${id}`, { method: "PATCH", body: { status } }).then((r) => r.order);
export const adminProducts = () => api("/api/admin/products").then((r) => r.products);
export const updateProduct = (id, patch) => api(`/api/admin/products/${id}`, { method: "PATCH", body: patch }).then((r) => r.product);
