// The basket, kept on this device (prices shown are re-checked by the server).
import { useEffect, useState } from "react";

const KEY = "kitchen:basket";
const EVENT = "basket-changed";
const read = () => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
const write = (v) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    /* unavailable */
  }
  window.dispatchEvent(new Event(EVENT));
};

export const basket = {
  items: read,
  set(itemId, quantity) {
    const items = read().filter((i) => i.itemId !== itemId);
    write(quantity > 0 ? [...items, { itemId, quantity: Math.min(30, quantity) }] : items);
  },
  clear: () => write([]),
};

export function useBasket() {
  const [items, setItems] = useState(read);
  useEffect(() => {
    const u = () => setItems(read());
    window.addEventListener(EVENT, u);
    return () => window.removeEventListener(EVENT, u);
  }, []);
  return items;
}
