import { useSyncExternalStore } from "react";

/** The model picker's value, shared by the home prompt and every project (in memory). */
let value = "auto";
const listeners = new Set<() => void>();

export function setModelChoice(next: string) {
  value = next;
  listeners.forEach((l) => l());
}

export function useModelChoice(): [string, (m: string) => void] {
  const current = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => value,
  );
  return [current, setModelChoice];
}
