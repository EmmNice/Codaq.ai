"use client";

/**
 * Agent preferences that must survive a page refresh: the chosen model and autonomous mode.
 * Stored in localStorage and shared live between every component (and tab) that uses them.
 */
import { useCallback, useSyncExternalStore } from "react";
import { isModeChoice, parseByokChoice } from "@codaq/core";
import type { ModelChoice } from "@/components/prompt/model-picker";

const MODEL_KEY = "codaq:model";
const AUTONOMY_KEY = "codaq:autonomy";
const EVENT = "codaq:prefs";

export type Autonomy = "ask" | "auto";

const listeners = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb); // other tabs
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
};

const read = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode: keep it for this page only */
  }
  window.dispatchEvent(new Event(EVENT));
};

// Older saved raw-model picks fall back to Auto (the plan's default mode).
const isModel = (v: string | null): v is ModelChoice => v === "auto" || isModeChoice(v) || Boolean(parseByokChoice(v));

/** The picker's value: Auto (default) or a Codaq mode. Anything unknown falls back to Auto. */
export function useModelChoice(): [ModelChoice, (m: ModelChoice) => void] {
  const value = useSyncExternalStore(
    listeners,
    () => {
      const v = read(MODEL_KEY);
      return isModel(v) ? v : "auto";
    },
    () => "auto" as ModelChoice,
  );
  return [value, useCallback((m: ModelChoice) => write(MODEL_KEY, m), [])];
}

/** "ask" (default): Codaq asks before sensitive steps. "auto": it works without asking. */
export function useAutonomy(): [Autonomy, (a: Autonomy) => void] {
  const value = useSyncExternalStore(
    listeners,
    () => (read(AUTONOMY_KEY) === "auto" ? "auto" : "ask") as Autonomy,
    () => "ask" as Autonomy,
  );
  return [value, useCallback((a: Autonomy) => write(AUTONOMY_KEY, a), [])];
}
