"use client";

import { useEffect, useState } from "react";
import type { AppConfig, PlanId, PlanModelInfo } from "@codaq/core";
import { api } from "./api";

type PlanModels = Record<PlanId, PlanModelInfo[]>;
let shared: Promise<PlanModels | null> | null = null;

/**
 * The models each plan includes right now, from the server (GET /app-config): staff's Plans &
 * models choices, without models that are switched off or not enabled yet. A model AWS enables
 * appears here within minutes, with no new release of the app. null while loading or if the
 * server can't be reached (callers then show the plan without a model list).
 */
export function usePlanModels(): PlanModels | null {
  const [models, setModels] = useState<PlanModels | null>(null);
  useEffect(() => {
    let live = true;
    shared ??= api<AppConfig>("/app-config", { auth: false })
      .then((c) => c.planModels ?? null)
      .catch(() => {
        shared = null; // try again next time
        return null;
      });
    void shared.then((m) => live && setModels(m));
    return () => {
      live = false;
    };
  }, []);
  return models;
}
