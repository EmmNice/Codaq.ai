// The shopping cart, kept on this device. Prices shown here are for display only:
// the server prices the order again from its own data.
import { useEffect, useState } from "react";

const KEY = "lagos-pantry:cart";
const EVENT = "cart-changed";

function read() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function write(items) {
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    /* unavailable */
  }
  window.dispatchEvent(new Event(EVENT));
}

export const cart = {
  items: read,
  add(productId, quantity = 1) {
    const items = read();
    const line = items.find((i) => i.productId === productId);
    if (line) line.quantity = Math.min(50, line.quantity + quantity);
    else items.push({ productId, quantity });
    write(items);
  },
  set(productId, quantity) {
    write(read().map((i) => (i.productId === productId ? { ...i, quantity } : i)).filter((i) => i.quantity > 0));
  },
  clear: () => write([]),
};

export function useCart() {
  const [items, setItems] = useState(read);
  useEffect(() => {
    const update = () => setItems(read());
    window.addEventListener(EVENT, update);
    return () => window.removeEventListener(EVENT, update);
  }, []);
  return items;
}
