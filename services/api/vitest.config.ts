import { defineConfig } from "vitest/config";

// Unit tests only. Live end-to-end tests (real AWS + Bedrock) run explicitly via `npm run e2e`.
export default defineConfig({
  test: { include: ["src/**/*.test.ts"], setupFiles: ["./src/test-setup.ts"] },
});
