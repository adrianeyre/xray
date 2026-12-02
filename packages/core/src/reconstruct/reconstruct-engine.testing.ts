// What the engine tests of reconstruct share. They are split across files,
// reconstruct-*.engine.test.ts, by what they reconstruct, so Vitest, which
// shards and parallelises by file, can run them side by side.

import { copyFile, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import type { Reconstruct } from "@xray/fixtures";

import { reconstruct } from "./reconstruct.js";

export const ROUND_TRIP_TIMEOUT_MS = 5 * 60_000;

const temporary: string[] = [];

/** Deletes every folder {@link scratch} made; each test file runs it after each test. */
export async function removeScratch(): Promise<void> {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5 })),
  );
}

export async function scratch(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "xray-reconstruct-"));
  temporary.push(folder);
  return folder;
}

/** The `xray-report.json` written into `folder`. */
export async function reportIn(folder: string): Promise<unknown> {
  return JSON.parse(await readFile(join(folder, "xray-report.json"), "utf8"));
}

/** Core's Reconstruction, as the Round-trip harness runs it; anything short of Full fails. */
export const xray: Reconstruct = async (assemblyPath, outputDirectory) => {
  const reconstruction = await reconstruct(assemblyPath, outputDirectory);
  if (!reconstruction.accepted) {
    throw new Error(reconstruction.classification.explanation);
  }
  if (reconstruction.outcome !== "full") {
    throw new Error(
      `Partial Reconstruction: the Recovered Solution did not build.\n${reconstruction.build?.output ?? ""}`,
    );
  }
};

/**
 * A copy of the build output holding the Assembly at `assemblyPath`, but not
 * its PDB, as an Assembly is often given: reconstructed from it, the
 * decompiler names its locals, and its files are laid out by namespace.
 */
export async function withoutPdb(assemblyPath: string): Promise<string> {
  const copy = await scratch();
  const built = dirname(assemblyPath);
  for (const entry of await readdir(built, { withFileTypes: true })) {
    if (entry.isFile() && !/\.pdb$/i.test(entry.name)) {
      await copyFile(join(built, entry.name), join(copy, entry.name));
    }
  }
  return join(copy, basename(assemblyPath));
}

/** As {@link xray}, of the Assembly without its PDB beside it. */
export const xrayWithoutPdb: Reconstruct = async (
  assemblyPath,
  outputDirectory,
) => xray(await withoutPdb(assemblyPath), outputDirectory);
// The ladder's next rungs (PRD §10), each a construct decompiled code must
// keep exactly: control flow, classes and structs, generics, closures and
// LINQ, async/await, then records and pattern matching, with the newer
// language features beside them. Each is built with a PDB, which names its
// locals and lays its files out (FR-4); each must pass without it too, as
// the decompiler names and lays them out.
export const ladder = [
  "control-flow",
  "classes-structs",
  "generics",
  "closures-linq",
  "async-await",
  "records-patterns",
  "newer-features",
];
