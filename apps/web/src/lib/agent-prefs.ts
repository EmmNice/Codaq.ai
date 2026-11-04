"use client";

/**
 * Agent preferences that must survive a page refresh: the chosen model and autonomous mode.
 * Stored in localStorage and shared live between every component (and tab) that uses them.
 */
import { useCallback, useSyncExternalStore } from "react";
import { isModeChoice, isModelId, parseByokChoice } from "@codaq/core";
import type { ModelChoice } from "@/components/prompt/model-picker";

const MODEL_KEY = "codaq:model";
const AUTONOMY_KEY = "codaq:autonomy";
const AUTONOMY_CHOSEN_KEY = "codaq:autonomy-chosen";
const PLAN_DEFAULT_KEY = "codaq:plan-default";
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
const isModel = (v: string | null): v is ModelChoice => v === "auto" || isModeChoice(v) || (v !== null && isModelId(v)) || Boolean(parseByokChoice(v));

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
  return [
    value,
    useCallback((a: Autonomy) => {
      write(AUTONOMY_CHOSEN_KEY, "1");
      write(AUTONOMY_KEY, a);
    }, []),
  ];
}

/** Whether a paid user has picked Ask first / Autonomous yet (asked once, on their first message). */
export function useAutonomyChosen(): boolean {
  return useSyncExternalStore(listeners, () => read(AUTONOMY_CHOSEN_KEY) === "1", () => true);
}

/** Paid plans: start each request in Plan mode (default on). Settings → AI & agent. */
export function usePlanDefault(): [boolean, (v: boolean) => void] {
  const value = useSyncExternalStore(listeners, () => read(PLAN_DEFAULT_KEY) !== "0", () => true);
  return [value, useCallback((v: boolean) => write(PLAN_DEFAULT_KEY, v ? "1" : "0"), [])];
}

const SEND_KEY = "codaq:send-behavior";
const PREVIEW_KEY = "codaq:auto-preview";

/** Messages sent while Codaq works: "steer" changes the current task, "queue" runs them next. */
export type SendBehavior = "steer" | "queue";
export function useSendBehavior(): [SendBehavior, (v: SendBehavior) => void] {
  const value = useSyncExternalStore(listeners, () => (read(SEND_KEY) === "queue" ? "queue" : "steer") as SendBehavior, () => "steer" as SendBehavior);
  return [value, useCallback((v: SendBehavior) => write(SEND_KEY, v), [])];
}

/** Open Preview by itself when a build finishes (default on). */
export function useAutoPreview(): [boolean, (v: boolean) => void] {
  const value = useSyncExternalStore(listeners, () => read(PREVIEW_KEY) !== "0", () => true);
  return [value, useCallback((v: boolean) => write(PREVIEW_KEY, v ? "1" : "0"), [])];
}

