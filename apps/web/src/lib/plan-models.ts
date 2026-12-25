"use client";

import { useEffect, useState } from "react";
import { PLANS, type AppConfig, type Plan, type PlanId, type PlanModelInfo } from "@codaq/core";
import { api } from "./api";

type PlanModels = Record<PlanId, PlanModelInfo[]>;
let shared: Promise<AppConfig | null> | null = null;

/** GET /app-config, fetched once. null while loading or if the server can't be reached. */
function usePublicConfig(): AppConfig | null {
  const [config, setConfig] = useState<AppConfig | null>(null);
  useEffect(() => {
    let live = true;
    shared ??= api<AppConfig>("/app-config", { auth: false }).catch(() => {
      shared = null; // try again next time
      return null;
    });
    void shared.then((c) => live && setConfig(c));
    return () => {
      live = false;
    };
  }, []);
  return config;
}

/**
 * The models each plan includes right now, from the server (GET /app-config): staff's Plans &
 * models choices, without models that are switched off or not enabled yet. A model AWS enables
 * appears here within minutes, with no new release of the app. null while loading or if the
 * server can't be reached (callers then show the plan without a model list).
 */
export function usePlanModels(): PlanModels | null {
  return usePublicConfig()?.planModels ?? null;
}

/**
 * Plans with the prices and credit set in Console → Settings. The built-in ones show until the
 * server answers (or if it can't be reached).
 */
export function usePlans(): Record<PlanId, Plan> {
  return usePublicConfig()?.plans ?? PLANS;
}
