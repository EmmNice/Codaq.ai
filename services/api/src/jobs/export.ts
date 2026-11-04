/** Builds a bulk export of a user's apps (invoked asynchronously by POST /me/exports). */
import { runExport } from "../lib/exports.js";

export const main = async (event: { sub: string; exportId: string }) => {
  if (!event?.sub || !event.exportId) return;
  await runExport(event);
};
