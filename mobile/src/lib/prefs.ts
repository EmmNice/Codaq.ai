import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";

/**
 * Agent preferences kept across restarts, like the web's localStorage "codaq:model" and
 * "codaq:autonomy" (apps/web/src/lib/agent-prefs.ts): the model picker's value and whether Codaq
 * asks before sensitive steps ("ask", default) or works without asking ("auto").
 */
export type Autonomy = "ask" | "auto";
export type SendBehavior = "steer" | "queue";
const state = { model: "auto", autonomy: "ask" as Autonomy, autonomyChosen: false, planDefault: true, send: "steer" as SendBehavior, autoPreview: true };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

void AsyncStorage.multiGet(["codaq:model", "codaq:autonomy", "codaq:autonomy-chosen", "codaq:plan-default", "codaq:send-behavior", "codaq:auto-preview"]).then((pairs) => {
  const m = pairs[0]?.[1];
  const a = pairs[1]?.[1];
  if (m) state.model = m;
  if (a === "auto" || a === "ask") state.autonomy = a;
  state.autonomyChosen = pairs[2]?.[1] === "1";
  state.planDefault = pairs[3]?.[1] !== "0";
  state.send = pairs[4]?.[1] === "queue" ? "queue" : "steer";
  state.autoPreview = pairs[5]?.[1] !== "0";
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

function pref<K extends "send" | "autoPreview">(key: K, storageKey: string, encode: (v: (typeof state)[K]) => string): () => [(typeof state)[K], (v: (typeof state)[K]) => void] {
  return () => {
    const v = useSyncExternalStore(subscribe, () => state[key]);
    return [
      v,
      (next) => {
        state[key] = next;
        void AsyncStorage.setItem(storageKey, encode(next));
        emit();
      },
    ];
  };
}
/** Messages sent while Codaq works: "steer" changes the current task, "queue" runs them next. */
export const useSendBehavior = pref("send", "codaq:send-behavior", (v) => v);
/** Open Preview by itself when a build finishes (default on). */
export const useAutoPreview = pref("autoPreview", "codaq:auto-preview", (v) => (v ? "1" : "0"));
