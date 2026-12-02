import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Many tests start processes: xray itself, the engine, `dotnet build`. On
    // a busy CI runner, building beside them, those take longer than Vitest's
    // default 5 s; tests that take longer still set their own timeout.
    testTimeout: 30_000,
    // The server's tests serve the real web app, built fresh, and reconstruct
    // the Fixtures with the real engine.
    globalSetup: ["../core/src/engine/build-engine.ts", "../web/build-web.ts"],
    // The web app's client is tested with Node.js's EventSource, which
    // connects again as a browser's does.
    execArgv: ["--experimental-eventsource"],
  },
});
