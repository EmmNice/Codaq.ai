/**
 * Settings → API integration (bring your own key). Paid plans only.
 *
 *   GET    /byok                    the saved keys (provider, masked hint, model, enabled; never the key)
 *   PUT    /byok/{provider}         { apiKey, model? } → checked with the provider, then stored encrypted
 *   PATCH  /byok/{provider}         { enabled?, model? }  (a new model is tested with the provider first)
 *   GET    /byok/{provider}/models  the models the key can use, fetched again from the provider
 *   DELETE /byok/{provider}
 */
import { API_KEY_SHAPE, BYOK_INFO, BYOK_MODEL_PATTERN, isByokProvider } from "@codaq/core";
import { z } from "zod";
import { audit } from "../lib/audit.js";
import { ByokError, pickWorkingModel, validateKey } from "../lib/byok-providers.js";
import { clearKeyProblem, deleteKey, listKeys, requireByokPlan, saveKey, saveModelList, storedKey, updateKey } from "../lib/byok-store.js";
import { handler, HttpError, json, liveCaller, parseBody, type AuthedEvent } from "../lib/http.js";
import { hit, HOUR, MINUTE } from "../lib/rate.js";

const SaveBody = z.object({ apiKey: z.string().trim().min(16).max(512), model: z.string().trim().regex(BYOK_MODEL_PATTERN).optional() });
const PatchBody = z
  .object({ enabled: z.boolean().optional(), model: z.string().trim().regex(BYOK_MODEL_PATTERN).optional() })
  .refine((b) => b.enabled !== undefined || b.model !== undefined, "Nothing to update.");

const STATUS: Record<string, number> = { MODEL_NOT_ALLOWED: 400, NO_CREDIT: 400, INVALID_KEY: 400, PERMISSION_DENIED: 400, MODEL_NOT_FOUND: 400, BAD_REQUEST: 400, RATE_LIMITED: 429, PROVIDER_UNAVAILABLE: 502 };

export const main = handler(async (event: AuthedEvent) => {
  const me = await liveCaller(event);
  if ((await hit("BYOK", me.sub, MINUTE)) > 30) throw new HttpError(429, "RATE_LIMITED");
  await requireByokPlan(me.sub);
  const provider = event.pathParameters?.provider;
  if (provider !== undefined && !isByokProvider(provider)) throw new HttpError(404, "UNKNOWN_PROVIDER");

  switch (event.routeKey) {
    case "GET /byok":
      return json(200, { keys: await listKeys(me.sub), providers: Object.values(BYOK_INFO).map((p) => ({ id: p.id, label: p.label, keyUrl: p.keyUrl, keyHelp: p.keyHelp, usualPrefixes: p.usualPrefixes, defaultModel: p.defaultModel })) });

    case "PUT /byok/{provider}": {
      if ((await hit("BYOKVALIDATE", me.sub, HOUR)) > 20) throw new HttpError(429, "RATE_LIMITED", "Too many key checks. Try again in an hour.");
      const body = parseBody(event, SaveBody);
      const p = provider!;
      // Only a sanity check (no spaces, sensible length): the provider decides whether it's a real key,
      // so a new key format from any provider works without a Codaq update.
      if (!API_KEY_SHAPE.test(body.apiKey)) throw new HttpError(400, "INVALID_KEY", `That doesn't look like an API key (no spaces, at least 16 characters). ${BYOK_INFO[p].keyHelp}`);
      let models: Awaited<ReturnType<typeof validateKey>>["models"];
      try {
        ({ models } = await validateKey(p, body.apiKey));
      } catch (e) {
        if (e instanceof ByokError) throw new HttpError(STATUS[e.code] ?? 400, e.code, e.message);
        throw e;
      }
      const ids = models.map((m) => m.id);
      if (body.model && ids.length && !ids.includes(body.model)) throw new HttpError(400, "MODEL_NOT_FOUND", `This key can't use ${body.model}. Choose one of the models listed.`);
      // One tiny call proves the key can really use the model (some listed models are refused).
      const picked = await pickWorkingModel(p, body.apiKey, ids, body.model);
      if (!picked.model) {
        const e = picked.lastError;
        if (e) throw new HttpError(STATUS[e.code] ?? 400, e.code, e.message);
        throw new HttpError(400, "MODEL_NOT_FOUND", `This key couldn't run any of ${BYOK_INFO[p].label}'s usual models. Choose a model and try again.`);
      }
      const model = picked.model;
      const saved = await saveKey(me.sub, p, body.apiKey, model, models);
      await audit({ actor: me.sub, action: "BYOK_SAVE", target: p, details: { model, hint: saved.hint } });
      return json(200, saved);
    }

    case "PATCH /byok/{provider}": {
      const body = parseBody(event, PatchBody);
      if (body.model) {
        // Test the new model with the provider before switching to it.
        if ((await hit("BYOKVALIDATE", me.sub, HOUR)) > 40) throw new HttpError(429, "RATE_LIMITED", "Too many model checks. Try again in an hour.");
        const apiKey = await storedKey(me.sub, provider!);
        const picked = await pickWorkingModel(provider!, apiKey, [], body.model);
        // A busy model (rate limited) still exists and works; anything else means it can't be used.
        if (!picked.model && picked.lastError?.code !== "RATE_LIMITED") {
          const e = picked.lastError;
          throw new HttpError(e ? (STATUS[e.code] ?? 400) : 400, e?.code ?? "MODEL_NOT_FOUND", e?.message ?? `${body.model} didn't answer. Choose another model.`);
        }
        await clearKeyProblem(me.sub, provider!);
      }
      const saved = await updateKey(me.sub, provider!, body);
      await audit({ actor: me.sub, action: "BYOK_UPDATE", target: provider, details: body });
      return json(200, saved);
    }

    case "GET /byok/{provider}/models": {
      if ((await hit("BYOKVALIDATE", me.sub, HOUR)) > 40) throw new HttpError(429, "RATE_LIMITED", "Too many refreshes. Try again in an hour.");
      const apiKey = await storedKey(me.sub, provider!);
      try {
        const { models } = await validateKey(provider!, apiKey);
        await saveModelList(me.sub, provider!, models);
        return json(200, { models });
      } catch (e) {
        if (e instanceof ByokError) throw new HttpError(STATUS[e.code] ?? 400, e.code, e.message);
        throw e;
      }
    }

    case "DELETE /byok/{provider}":
      await deleteKey(me.sub, provider!);
      await audit({ actor: me.sub, action: "BYOK_DELETE", target: provider });
      return json(200, { ok: true });

    default:
      throw new HttpError(404, "NOT_FOUND");
  }
});
