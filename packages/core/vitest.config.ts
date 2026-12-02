import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Many tests start processes: xray itself, the engine, `dotnet build`. On
    // a busy CI runner, building beside them, those take longer than Vitest's
    // default 5 s; tests that take longer still set their own timeout.
    testTimeout: 30_000,
    globalSetup: ["src/engine/build-engine.ts"],
  },
});
