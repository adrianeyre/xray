// These run the real engine, built by the global setup (../engine/build-engine.ts),
// and the real `dotnet build`, on the real Fixtures: the Round-trip of each Fixture with its PDB.
// reconstruct-engine.testing.ts holds what these files share.

import { formatRoundTrip, roundTrip } from "@xray/fixtures";
import { afterEach, describe, expect, it } from "vitest";

import {
  ROUND_TRIP_TIMEOUT_MS,
  removeScratch,
  xray,
  ladder,
} from "./reconstruct-engine.testing.js";

afterEach(removeScratch);

describe("reconstruct (against the real engine): the Round-trip of each Fixture with its PDB", () => {
  it(
    "makes a Full Reconstruction of the arithmetic Fixture, which passes the Round-trip",
    async () => {
      const result = await roundTrip("arithmetic", xray);

      expect(result.passed, formatRoundTrip(result)).toBe(true);
      expect(result.runs.length).toBeGreaterThan(0);
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it(
    "makes a Full Reconstruction of the netcoreapp3.1 Fixture, which passes the Round-trip",
    async () => {
      const result = await roundTrip("netcoreapp31-console", xray);

      expect(result.passed, formatRoundTrip(result)).toBe(true);
      expect(result.runs.length).toBeGreaterThan(0);
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it(
    "makes a Full Reconstruction of the unsafe-nullable Fixture, which passes the Round-trip",
    async () => {
      const result = await roundTrip("unsafe-nullable", xray);

      expect(result.passed, formatRoundTrip(result)).toBe(true);
      expect(result.runs.length).toBeGreaterThan(0);
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it.each(ladder)(
    "makes a Full Reconstruction of the %s Fixture, which passes the Round-trip",
    async (fixture) => {
      const result = await roundTrip(fixture, xray);

      expect(result.passed, formatRoundTrip(result)).toBe(true);
      expect(result.runs.length).toBeGreaterThan(0);
    },
    ROUND_TRIP_TIMEOUT_MS,
  );
});
