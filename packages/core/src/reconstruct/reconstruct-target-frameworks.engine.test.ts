// These run the real engine, built by the global setup (../engine/build-engine.ts),
// and the real `dotnet build`, on the real Fixtures: generated regexes, project properties and target frameworks.
// reconstruct-engine.testing.ts holds what these files share.

import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  buildFixture,
  formatRoundTrip,
  roundTrip,
  runAssembly,
  runsOn,
} from "@xray/fixtures";
import { afterEach, describe, expect, it } from "vitest";

import { inspectAssembly } from "../inspect/inspect-assembly.js";
import { reconstruct } from "./reconstruct.js";
import type { XrayReport } from "./xray-report.js";
import {
  ROUND_TRIP_TIMEOUT_MS,
  removeScratch,
  scratch,
  reportIn,
  xray,
  withoutPdb,
  xrayWithoutPdb,
} from "./reconstruct-engine.testing.js";

afterEach(removeScratch);

describe("reconstruct (against the real engine): generated regexes, project properties and target frameworks", () => {
  describe("the generated-regex Fixture", () => {
    it(
      "makes a Full Reconstruction of it, which passes the Round-trip",
      async () => {
        const result = await roundTrip("generated-regex", xray);

        expect(result.passed, formatRoundTrip(result)).toBe(true);
        expect(result.runs.length).toBeGreaterThan(0);
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it(
      "makes a Full Reconstruction of it without its PDB, which passes the Round-trip",
      async () => {
        const result = await roundTrip("generated-regex", xrayWithoutPdb);

        expect(result.passed, formatRoundTrip(result)).toBe(true);
        expect(result.runs.length).toBeGreaterThan(0);
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it.each([
      // Laid out by the PDB, which records the file Patterns was declared in,
      // though none of its code is in it.
      ["with its PDB", "Lexicon/Text/Expressions.cs", false],
      ["without its PDB", "Lexicon/Text/Patterns.cs", true],
    ])(
      "declares each [GeneratedRegex] method partial, for the generator to implement again, %s",
      async (_, patterns, withoutItsPdb) => {
        const { assemblyPath } = await buildFixture("generated-regex");
        const output = join(await scratch(), "out");

        const reconstruction = await reconstruct(
          withoutItsPdb ? await withoutPdb(assemblyPath) : assemblyPath,
          output,
          { build: false },
        );

        if (!reconstruction.accepted) {
          throw new Error(reconstruction.classification.explanation);
        }
        const sources = reconstruction.solution.files
          .filter((file) => file.endsWith(".cs"))
          .sort();
        expect(sources).toEqual(
          [
            "Lexicon/Document.cs",
            "Lexicon/Program.cs",
            "Lexicon/Properties/AssemblyInfo.cs",
            "Lexicon/Text/Masker.cs",
            "Lexicon/Token.cs",
            patterns,
          ].sort(),
        );
        const code = (
          await Promise.all(
            sources.map((file) => readFile(join(output, file), "utf8")),
          )
        ).join("\n");
        for (const line of [
          "internal static partial class Program",
          '\t[GeneratedRegex("^[a-z]+$")]\n\tprivate static partial Regex Command();',
          "internal static partial class Patterns",
          '\t[GeneratedRegex("-?\\\\d+", RegexOptions.CultureInvariant, 1000, "en-US")]\n\tpublic static partial Regex Number();',
          '\t[GeneratedRegex("hel+o", RegexOptions.IgnoreCase | RegexOptions.NonBacktracking)]\n\tpublic static partial Regex Greeting();',
          '\t[GeneratedRegex("^i$", RegexOptions.IgnoreCase, "tr-TR")]\n\tpublic static partial Regex TurkishI();',
          "internal sealed partial class Masker(char mask)",
          "\tprivate partial Regex Vowels();",
          "internal readonly partial record struct Token(string Text)",
          "internal partial class Document<T>(T title)",
          "\tinternal static partial class Splitter",
          "\t\tprivate static partial Regex Separator();",
        ]) {
          expect(code).toContain(line);
        }
        // Nothing the generator wrote: no Regex of its own, nor its Utilities.
        expect(code).not.toMatch(
          /\[GeneratedCode\(|RegularExpressions\.Generated|RegexRunner|Utilities|_[0-9]+\.Instance\b|_003CRegexGenerator_g_003E/,
        );
      },
      ROUND_TRIP_TIMEOUT_MS,
    );
  });

  it(
    "recovers the unsafe-nullable Fixture's project properties, rebuilding an Assembly with the same name, version and attributes",
    async () => {
      const { assemblyPath } = await buildFixture("unsafe-nullable");
      const output = join(await scratch(), "out");

      const reconstruction = await reconstruct(assemblyPath, output);

      // Unsafe code would not compile without AllowUnsafeBlocks (CS0227), and
      // an attribute declared twice would not either (CS0579): it builds
      // without a single warning.
      expect(reconstruction).toMatchObject({
        accepted: true,
        solution: {
          solutionPath: "Xray.UnsafeNullable.sln",
          projectPath: "Xray.UnsafeNullable/Xray.UnsafeNullable.csproj",
        },
        build: { succeeded: true, diagnostics: [] },
        outcome: "full",
      });
      if (!reconstruction.accepted) {
        throw new Error(reconstruction.classification.explanation);
      }
      // Laid out as the Fixture's source is, as its PDB records: Entry is
      // declared in Text/Directory.cs.
      expect(reconstruction.solution.files.toSorted()).toEqual([
        "Xray.UnsafeNullable.sln",
        "Xray.UnsafeNullable/Block.cs",
        "Xray.UnsafeNullable/Program.cs",
        "Xray.UnsafeNullable/Properties/AssemblyInfo.cs",
        "Xray.UnsafeNullable/Text/Directory.cs",
        "Xray.UnsafeNullable/Text/Nullability.cs",
        "Xray.UnsafeNullable/Xray.UnsafeNullable.csproj",
        "xray-report.json",
      ]);
      const project = await readFile(
        join(output, reconstruction.solution.projectPath),
        "utf8",
      );
      expect(project).toContain(
        "<AssemblyName>Xray.UnsafeNullable</AssemblyName>",
      );
      expect(project).toContain(
        "<RootNamespace>Fixtures.Pointers</RootNamespace>",
      );
      expect(project).toContain("<AllowUnsafeBlocks>true</AllowUnsafeBlocks>");
      expect(project).toContain("<Nullable>annotations</Nullable>");

      const rebuilt = join(
        output,
        "Xray.UnsafeNullable",
        "bin",
        "Debug",
        "net8.0",
        basename(assemblyPath),
      );
      expect(await inspectAssembly(rebuilt)).toMatchObject({
        accepted: true,
        summary: { assembly: reconstruction.summary.assembly },
      });
      // Each prints its full name, then every assembly and module attribute.
      const [original, recovered] = await Promise.all(
        [assemblyPath, rebuilt].map((path) => runAssembly(path, ["assembly"])),
      );
      expect(original?.stdout).toContain(
        "Xray.UnsafeNullable, Version=2.3.4.5, Culture=neutral, PublicKeyToken=null",
      );
      expect(original?.stdout).toContain(
        "[module: System.Security.UnverifiableCodeAttribute()]",
      );
      expect(recovered).toEqual(original);
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  // A .NET Framework program runs only on Windows; elsewhere, the next test
  // shows its Recovered Solution builds, for the same framework.
  it.runIf(runsOn("net48"))(
    "makes a Full Reconstruction of the net48 Fixture, which passes the Round-trip",
    async () => {
      const result = await roundTrip("net48-console", xray);

      expect(result.passed, formatRoundTrip(result)).toBe(true);
      expect(result.runs.length).toBeGreaterThan(0);
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it.each([
    ["net48-console", "net48", ".NETFramework,Version=v4.8"],
    ["netcoreapp31-console", "netcoreapp3.1", ".NETCoreApp,Version=v3.1"],
  ])(
    "keeps the %s Fixture's target framework, %s, exactly, in the project and in what it builds",
    async (fixture, moniker, frameworkName) => {
      const { assemblyPath, targetFramework } = await buildFixture(fixture);
      const output = join(await scratch(), "out");

      const reconstruction = await reconstruct(assemblyPath, output);

      expect(targetFramework).toBe(moniker);
      expect(reconstruction).toMatchObject({
        accepted: true,
        summary: { targetFramework: { moniker, frameworkName } },
        solution: { targetFramework: moniker },
        build: { succeeded: true },
        outcome: "full",
      });
      if (!reconstruction.accepted) {
        throw new Error(reconstruction.classification.explanation);
      }
      const project = await readFile(
        join(output, reconstruction.solution.projectPath),
        "utf8",
      );
      expect(project).toMatch(/^<Project Sdk="Microsoft\.NET\.Sdk">/);
      expect(project).toContain(
        `<TargetFramework>${moniker}</TargetFramework>`,
      );
      // .NET Framework's reference assemblies come from NuGet, on any OS.
      expect(
        project.includes(
          '<PackageReference Include="Microsoft.NETFramework.ReferenceAssemblies" Version="1.0.3" PrivateAssets="all" />',
        ),
      ).toBe(moniker === "net48");
      // The rebuilt Assembly records the same framework as the original.
      const name = reconstruction.summary.assembly.name;
      const rebuilt = join(
        output,
        name,
        "bin",
        "Debug",
        moniker,
        basename(assemblyPath),
      );
      expect(await inspectAssembly(rebuilt)).toMatchObject({
        accepted: true,
        summary: { targetFramework: reconstruction.summary.targetFramework },
      });
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  // Frameworks FR-8 supports on a best-effort basis: a library for each, built
  // beside a .NET 8 program that uses it, which runs it on every OS.
  const bestEffort = [
    {
      fixture: "net35-library",
      library: "Gradebook",
      moniker: "net35",
      frameworkName: null,
      inferredFrom: "CLR v2.0.50727 and its reference to System.Core 3.5.0.0",
    },
    {
      fixture: "netstandard20-library",
      library: "Measures",
      moniker: "netstandard2.0",
      frameworkName: ".NETStandard,Version=v2.0",
      inferredFrom: null,
    },
  ];

  it.each(bestEffort)(
    "makes a Full Reconstruction of the $fixture Fixture, its $moniker library a project for $moniker again, warning it is supported on a best-effort basis, which passes the Round-trip",
    async ({ fixture, library, moniker }) => {
      const workDirectory = await scratch();

      const result = await roundTrip(fixture, xray, { workDirectory });

      expect(result.passed, formatRoundTrip(result)).toBe(true);
      expect(result.runs.length).toBeGreaterThan(0);
      const { assemblyPath } = await buildFixture(fixture);
      const libraryPath = join(dirname(assemblyPath), `${library}.dll`);
      const report = (await reportIn(
        join(workDirectory, "recovered"),
      )) as XrayReport;
      expect(report).toMatchObject({
        outcome: "full",
        solution: {
          targetFramework: "net8.0",
          projects: [
            {
              assemblyPath,
              targetFramework: "net8.0",
              projectReferences: [`${library}/${library}.csproj`],
            },
            {
              assemblyPath: libraryPath,
              projectPath: `${library}/${library}.csproj`,
              targetFramework: moniker,
              outputType: "Library",
            },
          ],
        },
        warnings: [
          {
            kind: "best-effort-target-framework",
            assemblyPath: libraryPath,
          },
        ],
      });
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it.each(bestEffort)(
    "makes a Full Reconstruction of the $fixture Fixture without its PDBs, which passes the Round-trip",
    async ({ fixture }) => {
      const result = await roundTrip(fixture, xrayWithoutPdb);

      expect(result.passed, formatRoundTrip(result)).toBe(true);
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it.each(bestEffort)(
    "reconstructs $library, the $fixture Fixture's library, on its own into a project for $moniker, which builds for the same framework, and says how far it is supported",
    async ({ fixture, library, moniker, frameworkName, inferredFrom }) => {
      const { outputDirectory } = await buildFixture(fixture);
      const libraryPath = join(outputDirectory, `${library}.dll`);
      const output = join(await scratch(), "out");

      const reconstruction = await reconstruct(libraryPath, output, {
        siblings: false,
      });

      const targetFramework = {
        moniker,
        frameworkName,
        inferredFrom,
        support: "best-effort",
      };
      expect(reconstruction).toMatchObject({
        accepted: true,
        summary: { targetFramework, outputKind: "library" },
        solution: {
          projectPath: `${library}/${library}.csproj`,
          targetFramework: moniker,
          outputType: "Library",
        },
        build: { succeeded: true },
        outcome: "full",
        reasons: [],
        warnings: [
          {
            kind: "best-effort-target-framework",
            assemblyPath: libraryPath,
            message: expect.stringMatching(
              new RegExp(
                `^${library}\\.dll targets ${moniker.replace(".", "\\.")}, which Xray supports only on a best-effort basis`,
              ),
            ) as unknown,
          },
        ],
      });
      if (!reconstruction.accepted) {
        throw new Error(reconstruction.classification.explanation);
      }
      const project = await readFile(
        join(output, reconstruction.solution.projectPath),
        "utf8",
      );
      expect(project).toContain(
        `<TargetFramework>${moniker}</TargetFramework>`,
      );
      // .NET Framework's reference assemblies come from NuGet, on any OS.
      expect(
        project.includes(
          '<PackageReference Include="Microsoft.NETFramework.ReferenceAssemblies" Version="1.0.3" PrivateAssets="all" />',
        ),
      ).toBe(moniker === "net35");
      // The rebuilt Assembly is told to be for the same framework, as the original was.
      const rebuilt = join(
        output,
        library,
        "bin",
        "Debug",
        moniker,
        `${library}.dll`,
      );
      expect(await inspectAssembly(rebuilt)).toMatchObject({
        accepted: true,
        summary: { targetFramework },
      });
    },
    ROUND_TRIP_TIMEOUT_MS,
  );
});
