import { defineConfig } from "vitest/config";

// Model endpoints and prices are server-only; tests load them like the API does.
export default defineConfig({ test: { setupFiles: ["./src/test-setup.ts"] } });
