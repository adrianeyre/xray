import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Many tests start processes: xray itself, the engine, `dotnet build`. On
    // a busy CI runner, building beside them, those take longer than Vitest's
    // default 5 s; tests that take longer still set their own timeout.
    testTimeout: 30_000,
    // The binary's tests run `xray doctor` and `xray inspect` against the real
    // engine, and `xray ui` serving the real web app.
    globalSetup: ["../core/src/engine/build-engine.ts", "../web/build-web.ts"],
  },
});
