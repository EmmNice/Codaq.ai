// node --test --experimental-strip-types src/lib/task-status.test.ts  (npm run test)
import assert from "node:assert/strict";
import { test } from "node:test";
import { IDLE_CHECKS_NEEDED, MIN_AGE_FOR_IDLE_MS, taskOutcome, type TaskSnapshot } from "./task-status.ts";

const MAX = 16 * 60_000;
const t0 = 1_000_000;
const task: TaskSnapshot = { generationId: "g2", baselineCreatedAt: "2026-10-24T10:00:00.000Z", startedAt: t0 };
const old = { generationId: "g1", createdAt: "2026-10-24T10:00:00.000Z" };
const mine = { generationId: "g2", createdAt: "2026-10-24T10:05:00.000Z" };

test("finished when the task's own record appears, even with 30+ older records (list is capped)", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ generationId: `x${i}`, createdAt: `2026-10-24T09:${String(i).padStart(2, "0")}:00.000Z` }));
  assert.deepEqual(taskOutcome(task, { generations: [...many.slice(1), mine], activeGenerations: 1, now: t0 + 5_000, idleChecks: 0 }, MAX), { kind: "finished", generationId: "g2" });
});

test("without a generation id, a record newer than the baseline counts", () => {
  const t = { ...task, generationId: null };
  assert.equal(taskOutcome(t, { generations: [old], activeGenerations: 1, now: t0 + 60_000, idleChecks: 0 }, MAX).kind, "running");
  assert.equal(taskOutcome(t, { generations: [old, mine], activeGenerations: 0, now: t0 + 60_000, idleChecks: 0 }, MAX).kind, "finished");
  assert.equal(taskOutcome({ ...t, baselineCreatedAt: null }, { generations: [mine], activeGenerations: 0, now: t0 + 1, idleChecks: 0 }, MAX).kind, "finished");
});

test("still running while the account has an active task", () => {
  assert.equal(taskOutcome(task, { generations: [old], activeGenerations: 1, now: t0 + 10 * 60_000, idleChecks: 5 }, MAX).kind, "running");
});

test("idle account: ended only after the worker had time to start and on repeated checks", () => {
  const obs = { generations: [old], activeGenerations: 0 };
  assert.equal(taskOutcome(task, { ...obs, now: t0 + MIN_AGE_FOR_IDLE_MS - 1, idleChecks: 9 }, MAX).kind, "running");
  assert.equal(taskOutcome(task, { ...obs, now: t0 + MIN_AGE_FOR_IDLE_MS, idleChecks: IDLE_CHECKS_NEEDED - 2 }, MAX).kind, "running");
  assert.equal(taskOutcome(task, { ...obs, now: t0 + MIN_AGE_FOR_IDLE_MS, idleChecks: IDLE_CHECKS_NEEDED - 1 }, MAX).kind, "ended-without-result");
});

test("older API without activeGenerations: waits until the worker timeout, then gives up", () => {
  const obs = { generations: [old], activeGenerations: undefined, idleChecks: 9 };
  assert.equal(taskOutcome(task, { ...obs, now: t0 + MAX }, MAX).kind, "running");
  assert.equal(taskOutcome(task, { ...obs, now: t0 + MAX + 1 }, MAX).kind, "gave-up");
});
