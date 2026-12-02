import { defineConfig } from "vitest/config";

// Every workspace package, and the Fixtures, is a Vitest project of its own,
// so `pnpm test` at the root runs them all.
//
// `pnpm test --coverage` measures the packages' source with V8 and writes
// coverage/lcov.info, which CI sends to Codecov. CI runs the tests in shards
// (`--shard=1/6` and so on), each sending its own report; Codecov merges them
// into the commit's figure.
export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      // Matched within each project, so `src/` of every package.
      include: ["**/src/**/*.{ts,tsx}"],
      exclude: [
        "**/*.test.{ts,tsx}",
        "**/*.testing.ts",
        "**/*.d.ts",
        "**/fakes/**",
      ],
      reporter: ["text-summary", "lcov"],
      reportsDirectory: "coverage",
      // A shard with a failing test still reports what it covered.
      reportOnFailure: true,
    },
    projects: ["packages/*", "fixtures"],
  },
});
