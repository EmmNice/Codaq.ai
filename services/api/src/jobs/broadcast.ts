/**
 * Works through a broadcast (lib/broadcast.ts). Stops a minute before its timeout and hands the
 * remaining customers to a new invocation.
 */
import type { Context } from "aws-lambda";
import { continueBroadcast, finishBroadcast, getBroadcast, sendBroadcastPage } from "../lib/broadcast.js";

export async function main(event: { broadcastId: string; cursor?: Record<string, unknown> }, context?: Context) {
  const b = await getBroadcast(event.broadcastId);
  if (!b || b.status === "done") return { skipped: true };
  let cursor = event.cursor;
  try {
    for (;;) {
      const { next } = await sendBroadcastPage(b, cursor);
      if (!next) {
        await finishBroadcast(b.id, "done");
        return { done: true };
      }
      cursor = next;
      if (context && context.getRemainingTimeInMillis() < 60_000) {
        await continueBroadcast(b.id, cursor);
        return { continued: true };
      }
    }
  } catch (e) {
    console.error("broadcast failed", { broadcastId: b.id, error: (e as Error).message });
    await finishBroadcast(b.id, "failed");
    throw e;
  }
}
