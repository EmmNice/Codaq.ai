// The signed-in session on this device. Codaq module: mobile-web.
import { useEffect, useState } from "react";

const KEY = "codaq:session";
const EVENT = "codaq:session-changed";

function read() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return s && (!s.expiresAt || Date.parse(s.expiresAt) > Date.now()) ? s : null;
  } catch {
    return null;
  }
}

export const getToken = () => read()?.token ?? null;
export const getUser = () => read()?.user ?? null;

export function setSession(session) {
  try {
    localStorage.setItem(KEY, JSON.stringify(session));
  } catch {
    /* unavailable */
  }
  window.dispatchEvent(new Event(EVENT));
}

export function clearSession() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* unavailable */
  }
  window.dispatchEvent(new Event(EVENT));
}

/** The current user (or null), updated when someone signs in or out. */
export function useUser() {
  const [user, setUser] = useState(getUser);
  useEffect(() => {
    const update = () => setUser(getUser());
    window.addEventListener(EVENT, update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener(EVENT, update);
      window.removeEventListener("storage", update);
    };
  }, []);
  return user;
}
