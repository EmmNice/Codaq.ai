// Calls to the POS API (server or demo), plus the offline sale queue.
import { useEffect, useState } from "react";
import { api } from "./api.js";

export const getProducts = () => api("/api/pos/products").then((r) => r.products);
export const report = (date) => api(`/api/pos/report?date=${date}`).then((r) => r.report);
export const adminProducts = () => api("/api/admin/products").then((r) => r.products);
export const saveProduct = (p) => api("/api/admin/products", { method: "PUT", body: p }).then((r) => r.product);
export const adjustStock = (id, body) => api(`/api/admin/products/${id}/stock`, { method: "POST", body }).then((r) => r.product);
export const listStaff = () => api("/api/admin/staff").then((r) => r.staff);
export const setStaff = (body) => api("/api/admin/staff", { method: "PUT", body }).then((r) => r.user);

const PRODUCTS_KEY = "pos:products";
const QUEUE_KEY = "pos:queue";
const EVENT = "pos-queue-changed";
const read = (k, d) => {
  try {
    return JSON.parse(localStorage.getItem(k) ?? "null") ?? d;
  } catch {
    return d;
  }
};
const write = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* storage full: keep going */
  }
};

/** Products, cached on the device so the till keeps working offline. */
export async function productsWithCache() {
  try {
    const list = await getProducts();
    write(PRODUCTS_KEY, list);
    return { products: list, cached: false };
  } catch (e) {
    const cached = read(PRODUCTS_KEY, null);
    if (cached && (e.code === "OFFLINE" || e.code === "NETWORK")) return { products: cached, cached: true };
    throw e;
  }
}

const isNetwork = (e) => e?.code === "OFFLINE" || e?.code === "NETWORK" || (e?.status ?? 0) >= 500;

/**
 * Records a sale. Online: sent straight away. Offline: kept on this device and sent later with the
 * same id, so it is never counted twice. Returns { sale, queued }.
 */
export async function sell(sale) {
  const body = { ...sale, id: sale.id ?? crypto.randomUUID(), soldAt: new Date().toISOString() };
  try {
    const r = await api("/api/pos/sales", { method: "POST", body, retries: 1, timeoutMs: 8_000 });
    return { sale: r.sale, queued: false };
  } catch (e) {
    if (!isNetwork(e)) throw e;
    write(QUEUE_KEY, [...read(QUEUE_KEY, []), { ...body, offline: true }]);
    window.dispatchEvent(new Event(EVENT));
    return { sale: body, queued: true };
  }
}

/** Sends queued sales. Stops at the first network failure; drops sales the server refuses (and reports them). */
export async function syncQueue() {
  const queue = read(QUEUE_KEY, []);
  const failed = [];
  let sent = 0;
  for (let i = 0; i < queue.length; i++) {
    try {
      await api("/api/pos/sales", { method: "POST", body: queue[i], retries: 0, timeoutMs: 8_000 });
      sent++;
    } catch (e) {
      if (isNetwork(e)) {
        // Still offline: keep the rest for next time; refused ones are set aside for the owner.
        write(QUEUE_KEY, queue.slice(i));
        if (failed.length) write("pos:rejected", [...read("pos:rejected", []), ...failed]);
        window.dispatchEvent(new Event(EVENT));
        return { sent, pending: queue.length - i, rejected: failed.length };
      }
      failed.push({ ...queue[i], error: e.message });
    }
  }
  write(QUEUE_KEY, []);
  if (failed.length) write("pos:rejected", [...read("pos:rejected", []), ...failed]);
  window.dispatchEvent(new Event(EVENT));
  return { sent, pending: 0, rejected: failed.length };
}

export function useQueueSize() {
  const [n, setN] = useState(() => read(QUEUE_KEY, []).length);
  useEffect(() => {
    const update = () => setN(read(QUEUE_KEY, []).length);
    window.addEventListener(EVENT, update);
    return () => window.removeEventListener(EVENT, update);
  }, []);
  return n;
}
