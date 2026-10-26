import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";

/**
 * Agent preferences kept across restarts, like the web's localStorage "codaq:model" and
 * "codaq:autonomy" (apps/web/src/lib/agent-prefs.ts): the model picker's value and whether Codaq
 * asks before sensitive steps ("ask", default) or works without asking ("auto").
 */
export type Autonomy = "ask" | "auto";
const state = { model: "auto", autonomy: "ask" as Autonomy, autonomyChosen: false, planDefault: true };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

void AsyncStorage.multiGet(["codaq:model", "codaq:autonomy", "codaq:autonomy-chosen", "codaq:plan-default"]).then((pairs) => {
  const m = pairs[0]?.[1];
  const a = pairs[1]?.[1];
  if (m) state.model = m;
  if (a === "auto" || a === "ask") state.autonomy = a;
  state.autonomyChosen = pairs[2]?.[1] === "1";
  state.planDefault = pairs[3]?.[1] !== "0";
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
      state.autonomyChosen = true;
      void AsyncStorage.multiSet([["codaq:autonomy", a], ["codaq:autonomy-chosen", "1"]]);
      emit();
    },
  ];
}

/** Whether a paid user has picked Ask first / Autonomous yet (asked once, on their first message). */
export function useAutonomyChosen(): boolean {
  return useSyncExternalStore(subscribe, () => state.autonomyChosen);
}

/** Paid plans: start requests in Plan mode (default on). Settings → AI & agent. */
export function usePlanDefault(): [boolean, (v: boolean) => void] {
  const v = useSyncExternalStore(subscribe, () => state.planDefault);
  return [
    v,
    (on) => {
      state.planDefault = on;
      void AsyncStorage.setItem("codaq:plan-default", on ? "1" : "0");
      emit();
    },
  ];
}
