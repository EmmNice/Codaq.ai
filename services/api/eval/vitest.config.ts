import { defineConfig } from "vitest/config";

// Evaluation suites run against a DEPLOYED stage. They all sign up throwaway accounts on the same
// SES-simulator canonical email, so they must never run in parallel (each setup removes the
// previous run's stale test accounts; eval/test-lock.ts serializes runs across processes).
// Run ONE suite per command, e.g.
//   npx vitest --run --config eval/vitest.config.ts eval/quality.test.ts
export default defineConfig({
  test: {
    include: ["eval/**/*.test.ts"],
    fileParallelism: false,
    maxConcurrency: 1,
    sequence: { concurrent: false },
    // Quality builds can take ~10 min plus screenshots/judging.
    testTimeout: 1_200_000,
    // setup may wait for another suite's shared test-account lock.
    hookTimeout: 50 * 60_000,
  },
});
