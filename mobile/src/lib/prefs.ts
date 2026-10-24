import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";

/**
 * Agent preferences kept across restarts, like the web's localStorage "codaq:model" and
 * "codaq:autonomy" (apps/web/src/lib/agent-prefs.ts): the model picker's value and whether Codaq
 * asks before sensitive steps ("ask", default) or works without asking ("auto").
 */
export type Autonomy = "ask" | "auto";
const state = { model: "auto", autonomy: "ask" as Autonomy };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

void AsyncStorage.multiGet(["codaq:model", "codaq:autonomy"]).then((pairs) => {
  const m = pairs[0]?.[1];
  const a = pairs[1]?.[1];
  if (m) state.model = m;
  if (a === "auto" || a === "ask") state.autonomy = a;
  emit();
});

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};

export function useModelChoice(): [string, (m: string) => void] {
  const v = useSyncExternalStore(subscribe, () => state.model);
  return [
    v,
    (m) => {
      state.model = m;
      void AsyncStorage.setItem("codaq:model", m);
      emit();
    },
  ];
}

export function useAutonomy(): [Autonomy, (a: Autonomy) => void] {
  const v = useSyncExternalStore(subscribe, () => state.autonomy);
  return [
    v,
    (a) => {
      state.autonomy = a;
      void AsyncStorage.setItem("codaq:autonomy", a);
      emit();
    },
  ];
}
