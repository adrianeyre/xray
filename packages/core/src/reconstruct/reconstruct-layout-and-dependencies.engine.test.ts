// These run the real engine, built by the global setup (../engine/build-engine.ts),
// and the real `dotnet build`, on the real Fixtures: layout, progress, PDBs, Sibling Assemblies and copied binaries.
// reconstruct-engine.testing.ts holds what these files share.

import { copyFile, cp, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  buildFixture,
  formatRoundTrip,
  roundTrip,
  type Reconstruct,
} from "@xray/fixtures";
import { afterEach, describe, expect, it } from "vitest";

import type { ProgressEvent } from "./progress.js";
import { reconstruct } from "./reconstruct.js";
import type { XrayReport } from "./xray-report.js";
import {
  ROUND_TRIP_TIMEOUT_MS,
  removeScratch,
  scratch,
  reportIn,
  xray,
  withoutPdb,
} from "./reconstruct-engine.testing.js";

afterEach(removeScratch);

describe("reconstruct (against the real engine): layout, progress, PDBs, Sibling Assemblies and copied binaries", () => {
  it(
    "lays the arithmetic Fixture out as <Name>.sln and <Name>/<Name>.csproj, keeping its target framework and output type",
    async () => {
      const { assemblyPath } = await buildFixture("arithmetic");
      const output = join(await scratch(), "out");

      const reconstruction = await reconstruct(assemblyPath, output);

      expect(reconstruction).toMatchObject({
        accepted: true,
        solution: {
          directory: output,
          solutionPath: "Arithmetic.sln",
          projectPath: "Arithmetic/Arithmetic.csproj",
          targetFramework: "net8.0",
          outputType: "Exe",
          // Program, in the root namespace: Arithmetic.
          files: [
            "Arithmetic.sln",
            "Arithmetic/Arithmetic.csproj",
            "Arithmetic/Properties/AssemblyInfo.cs",
            "Arithmetic/Program.cs",
            "xray-report.json",
          ],
          typeCount: 1,
        },
        build: { succeeded: true },
        outcome: "full",
      });
      expect(await reportIn(output)).toMatchObject({
        schemaVersion: 1,
        outcome: "full",
        reasons: [],
        inputs: { path: assemblyPath, options: { build: true, run: false } },
        inspect: { path: assemblyPath, assembly: { name: "Arithmetic" } },
        obfuscated: false,
        // Each of its references is the framework's.
        dependencies: [
          {
            reference: { name: "System.Console" },
            referencedBy: ["Arithmetic"],
            resolution: "framework",
          },
          {
            reference: { name: "System.Runtime" },
            referencedBy: ["Arithmetic"],
            resolution: "framework",
          },
        ],
        solution: { solutionPath: "Arithmetic.sln", typeCount: 1 },
        build: { succeeded: true },
      });
      expect((await readdir(output)).sort()).toEqual([
        "Arithmetic",
        "Arithmetic.sln",
        "xray-report.json",
      ]);
      const project = await readFile(
        join(output, "Arithmetic", "Arithmetic.csproj"),
        "utf8",
      );
      expect(project).toMatch(/^<Project Sdk="Microsoft\.NET\.Sdk">/);
      expect(project).toContain("<OutputType>Exe</OutputType>");
      expect(project).toContain("<TargetFramework>net8.0</TargetFramework>");
      expect(
        await readFile(join(output, "Arithmetic", "Program.cs"), "utf8"),
      ).toContain("internal static class Program");
      expect(
        await readFile(
          join(output, "Arithmetic", "Properties", "AssemblyInfo.cs"),
          "utf8",
        ),
      ).toContain('[assembly: AssemblyTitle("Arithmetic")]');
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it(
    "reports the arithmetic Fixture's progress through every stage, at least once a second",
    async () => {
      const { assemblyPath } = await buildFixture("arithmetic");
      const events: ProgressEvent[] = [];
      const arrivals: number[] = [];

      const reconstruction = await reconstruct(
        assemblyPath,
        join(await scratch(), "out"),
        {
          onProgress: (event) => {
            events.push(event);
            arrivals.push(performance.now());
          },
        },
      );

      expect(reconstruction).toMatchObject({ outcome: "full" });
      expect(
        events
          .filter((event) => event.kind !== "stage-progress")
          .map((event) => `${event.kind} ${event.stage}`),
      ).toEqual([
        "stage-started analyse",
        "stage-finished analyse",
        "stage-started decompile",
        "stage-finished decompile",
        "stage-started resolve-dependencies",
        "stage-finished resolve-dependencies",
        "stage-started generate",
        "stage-finished generate",
        "stage-started build",
        "stage-finished build",
        "stage-skipped run",
      ]);
      const gaps = arrivals.slice(1).map((at, i) => at - (arrivals[i] ?? at));
      expect(Math.max(...gaps)).toBeLessThan(1_000);
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it(
    "runs the arithmetic Fixture's rebuilt program when asked, recording its exit code and output",
    async () => {
      const { assemblyPath } = await buildFixture("arithmetic");
      const output = join(await scratch(), "out");
      const events: ProgressEvent[] = [];

      const reconstruction = await reconstruct(assemblyPath, output, {
        run: true,
        onProgress: (event) => events.push(event),
      });

      // Run with no arguments, the Fixture prints its usage and exits 1: a
      // Full Reconstruction all the same, as only a Round-trip can tell
      // whether the original would have exited so too.
      const run = {
        status: "exited",
        reason: null,
        program: "Arithmetic/bin/Debug/net8.0/Arithmetic.dll",
        exitCode: 1,
        stdout: "",
        stderr: expect.stringMatching(
          /^Usage: Arithmetic <int\|long\|double\|decimal> <left> <right>\r?\n$/,
        ) as unknown,
      };
      expect(reconstruction).toMatchObject({
        build: { succeeded: true },
        run,
        outcome: "full",
        reasons: [],
      });
      expect(
        events
          .filter((event) => event.kind !== "stage-progress")
          .map((event) => `${event.kind} ${event.stage}`)
          .slice(-3),
      ).toEqual([
        "stage-finished build",
        "stage-started run",
        "stage-finished run",
      ]);
      const report = JSON.parse(
        await readFile(join(output, "xray-report.json"), "utf8"),
      ) as XrayReport;
      expect(report).toMatchObject({
        outcome: "full",
        inputs: { options: { build: true, run: true } },
        run,
        timings: { run: expect.any(Number) as unknown },
      });
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it(
    "makes a Partial Reconstruction of the missing-reference Fixture, naming its Unresolved Dependency, and giving the build's error at its file and line",
    async () => {
      const { assemblyPath } = await buildFixture("missing-reference");
      const output = join(await scratch(), "out");

      const reconstruction = await reconstruct(assemblyPath, output);

      // Greetings.dll was left out of the Fixture's build output, so the
      // Recovered Solution cannot compile against it.
      const program = join(output, "MissingReference", "Program.cs");
      const lines = (await readFile(program, "utf8")).split(/\r?\n/);
      const line = lines.indexOf("using Greetings;") + 1;
      const error = {
        severity: "error",
        code: "CS0246",
        message:
          "The type or namespace name 'Greetings' could not be found (are you missing a using directive or an assembly reference?)",
        file: "MissingReference/Program.cs",
        line,
        column: "using ".length + 1,
        project: "MissingReference/MissingReference.csproj",
      };
      // Nothing beside it is Greetings, so nothing satisfies the reference.
      const greetings = {
        reference: {
          name: "Greetings",
          version: "1.0.0.0",
          culture: null,
          publicKeyToken: null,
        },
        referencedBy: ["MissingReference"],
        resolution: "unresolved",
        package: null,
        projectPath: null,
        copiedTo: null,
        path: null,
        reason:
          "Greetings is not strong-named, so a package of that name could be anyone's: Xray takes one only if it holds the very file beside the input, and there is no copy of Greetings 1.0.0.0, not strong-named beside it, so no package was looked for. No Managed Assembly named Greetings is beside the input to reconstruct or copy, so nothing satisfies it.",
      };
      const reasons = [
        { kind: "unresolved-dependencies", dependencies: [greetings] },
        { kind: "build-failed", errors: [error] },
      ];
      expect(line).toBeGreaterThan(0);
      expect(reconstruction).toMatchObject({
        accepted: true,
        build: { succeeded: false },
        outcome: "partial",
        reasons,
      });
      expect(
        reconstruction.accepted &&
          reconstruction.dependencies.map(
            ({ reference, resolution }) => `${reference.name} ${resolution}`,
          ),
      ).toEqual([
        "Greetings unresolved",
        "System.Console framework",
        "System.Runtime framework",
      ]);
      expect(await reportIn(output)).toMatchObject({
        schemaVersion: 1,
        outcome: "partial",
        reasons,
        inputs: { path: assemblyPath, options: { build: true, run: false } },
        inspect: { assembly: { name: "MissingReference" } },
        build: { succeeded: false, diagnostics: [error] },
      });
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  // Asked for a full PDB, the SDK writes a Windows one only on Windows.
  const debugSymbolsFormat =
    process.platform === "win32" ? "windows" : "portable";

  it(
    "makes a Full Reconstruction of the debug-symbols Fixture with its PDB, which passes the Round-trip, with its original local names and file layout",
    async () => {
      const workDirectory = await scratch();

      const result = await roundTrip("debug-symbols", xray, { workDirectory });

      expect(result.passed, formatRoundTrip(result)).toBe(true);
      expect(result.runs.length).toBeGreaterThan(0);
      const recovered = join(workDirectory, "recovered");
      const report = (await reportIn(recovered)) as XrayReport;
      const { assemblyPath } = await buildFixture("debug-symbols");
      const pdb = {
        status: "matching",
        path: join(dirname(assemblyPath), "DebugSymbols.pdb"),
        format: debugSymbolsFormat,
      };
      expect(report).toMatchObject({
        outcome: "full",
        inspect: { pdb },
        // Eleven types, in the Fixture's six source files: its partial
        // Statement is declared once, in the file most of it was. A Windows
        // PDB records no file for its two enums, which have no code, so there
        // each is in a file of its own.
        solution: {
          typeCount: 11,
          sourceFileCount: debugSymbolsFormat === "portable" ? 6 : 8,
          projects: [{ pdb }],
        },
        warnings: [],
      });
      // As the Fixture's source is laid out, not by namespace (Ledger.Banking,
      // Ledger.Reports.Columns…). A Windows PDB records no file for a type
      // with no code of its own, so there its interface and enums are laid
      // out by namespace, below the root namespace, Ledger.
      expect(report.solution.files.toSorted()).toEqual(
        [
          "DebugSymbols.sln",
          "DebugSymbols/Accounts/Account.cs",
          "DebugSymbols/Accounts/Errors/InsufficientFundsException.cs",
          ...(debugSymbolsFormat === "portable"
            ? ["DebugSymbols/Accounts/IAccountSource.cs"]
            : [
                "DebugSymbols/Banking/IAccountSource.cs",
                "DebugSymbols/Banking/TransactionKind.cs",
                "DebugSymbols/Reports/Columns/Alignment.cs",
              ]),
          "DebugSymbols/DebugSymbols.csproj",
          "DebugSymbols/Program.cs",
          "DebugSymbols/Properties/AssemblyInfo.cs",
          "DebugSymbols/Reports/Formatting.cs",
          "DebugSymbols/Reports/Statement.cs",
          "xray-report.json",
        ].toSorted(),
      );
      const read = (file: string) =>
        readFile(join(recovered, "DebugSymbols", ...file.split("/")), "utf8");
      // The locals as the Fixture's source names them.
      const program = await read("Program.cs");
      expect(program).toContain('Account account = new Account("Savings");');
      expect(program).toContain("for (int position = 0;");
      expect(program).toContain("string operation = args[position];");
      expect(program).toContain("string given = args[position + 1];");
      const account = await read("Accounts/Account.cs");
      expect(account).toContain("decimal missing = amount - Balance;");
      expect(account).toContain("Transaction recorded = new Transaction(");
      // Each file's types, together, as they were declared.
      expect(account).toContain("public sealed record Transaction(");
      expect(
        debugSymbolsFormat === "portable"
          ? account
          : await read("Banking/TransactionKind.cs"),
      ).toContain("public enum TransactionKind");
      const formatting = await read("Reports/Formatting.cs");
      expect(formatting).toContain("file static class Widths");
      expect(formatting).toContain("namespace Ledger.Reports.Columns");
      const statement = await read("Reports/Statement.cs");
      expect(statement).toContain(
        "foreach (Transaction entry in account.History)",
      );
      expect(statement).toContain("private string Totals()");
      expect(statement).toContain("decimal deposits = ");
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it(
    "ignores another build's PDB beside the debug-symbols Fixture with a warning, laying it out by namespace, and still passes the Round-trip",
    async () => {
      const workDirectory = await scratch();
      const { assemblyPath: arithmetic } = await buildFixture("arithmetic");
      let copied = "";
      // The Fixture's build, with the arithmetic Fixture's PDB in place of its own.
      const withOtherPdb: Reconstruct = async (assemblyPath, output) => {
        copied = await withoutPdb(assemblyPath);
        await copyFile(
          join(dirname(arithmetic), "Arithmetic.pdb"),
          join(dirname(copied), "DebugSymbols.pdb"),
        );
        await xray(copied, output);
      };

      const result = await roundTrip("debug-symbols", withOtherPdb, {
        workDirectory,
      });

      expect(result.passed, formatRoundTrip(result)).toBe(true);
      const report = (await reportIn(
        join(workDirectory, "recovered"),
      )) as XrayReport;
      const pdbPath = join(dirname(copied), "DebugSymbols.pdb");
      const reason =
        "DebugSymbols.pdb, a portable PDB, is not DebugSymbols.dll's own: its ID is not the one DebugSymbols.dll records, so it is another build's.";
      expect(report).toMatchObject({
        outcome: "full",
        inspect: {
          pdb: {
            status: "mismatched",
            path: pdbPath,
            format: "portable",
            reason,
          },
        },
        warnings: [
          {
            kind: "pdb-ignored",
            assemblyPath: copied,
            pdbPath,
            message: `Ignored the PDB beside DebugSymbols.dll, ${pdbPath}. ${reason} So DebugSymbols's local variables are named, and its source files laid out, as without a PDB.`,
          },
        ],
      });
      // By namespace, below the root namespace, Ledger: a file per type,
      // but for Formatter, named after the file of the file-scoped type it
      // uses, as that type's name records.
      expect(report.solution.files).toEqual(
        expect.arrayContaining([
          "DebugSymbols/Banking/Account.cs",
          "DebugSymbols/Banking/Transaction.cs",
          "DebugSymbols/Banking/TransactionKind.cs",
          "DebugSymbols/Banking/IAccountSource.cs",
          "DebugSymbols/Reports/Formatting.cs",
          "DebugSymbols/Reports/Columns/Column.cs",
        ]),
      );
      expect(report.solution).toMatchObject({
        typeCount: 11,
        sourceFileCount: 10,
      });
      const account = await readFile(
        join(
          workDirectory,
          "recovered",
          "DebugSymbols",
          "Banking",
          "Account.cs",
        ),
        "utf8",
      );
      expect(account).not.toContain("missing");
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it(
    "makes a Full Reconstruction of the multi-assembly Fixture, each Sibling Assembly a project of its own, which passes the Round-trip",
    async () => {
      const workDirectory = await scratch();

      const result = await roundTrip("multi-assembly", xray, { workDirectory });

      expect(result.passed, formatRoundTrip(result)).toBe(true);
      expect(result.runs.length).toBeGreaterThan(0);
      const recovered = join(workDirectory, "recovered");
      const report = (await reportIn(recovered)) as XrayReport;
      const { assemblyPath } = await buildFixture("multi-assembly");
      const beside = (file: string) => join(dirname(assemblyPath), file);
      expect(report).toMatchObject({
        outcome: "full",
        inputs: { options: { siblings: true } },
        siblingProblems: [],
        solution: {
          solutionPath: "MultiAssembly.sln",
          projects: [
            {
              assemblyPath,
              assemblyName: "MultiAssembly",
              projectPath: "MultiAssembly/MultiAssembly.csproj",
              outputType: "Exe",
              projectReferences: [
                "Inventory/Inventory.csproj",
                "Pricing/Pricing.csproj",
              ],
            },
            {
              assemblyPath: beside("Inventory.dll"),
              assemblyName: "Inventory",
              projectPath: "Inventory/Inventory.csproj",
              targetFramework: "net8.0",
              outputType: "Library",
              projectReferences: [],
              // Each Sibling Assembly is decompiled with its own PDB.
              pdb: { status: "matching", path: beside("Inventory.pdb") },
            },
            {
              assemblyPath: beside("Pricing.dll"),
              assemblyName: "Pricing",
              projectPath: "Pricing/Pricing.csproj",
              targetFramework: "net8.0",
              outputType: "Library",
              projectReferences: ["Inventory/Inventory.csproj"],
              pdb: { status: "matching", path: beside("Pricing.pdb") },
            },
          ],
        },
        warnings: [],
      });
      expect(report.solution.projects).toHaveLength(3);
      // Pricing keeps its own root namespace and version, and Inventory still
      // lets Pricing see its internals.
      expect(
        await readFile(join(recovered, "Pricing", "Pricing.csproj"), "utf8"),
      ).toContain("<RootNamespace>Shop.Pricing</RootNamespace>");
      const inventory = await readFile(
        join(recovered, "Inventory", "Properties", "AssemblyInfo.cs"),
        "utf8",
      );
      expect(inventory).toContain('[assembly: InternalsVisibleTo("Pricing")]');
      expect(inventory).toContain('[assembly: AssemblyVersion("1.4.0.0")]');
      expect(
        await readFile(join(recovered, "MultiAssembly.sln"), "utf8"),
      ).toMatch(
        /"MultiAssembly\\MultiAssembly\.csproj"[\s\S]*"Inventory\\Inventory\.csproj"[\s\S]*"Pricing\\Pricing\.csproj"/,
      );
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it(
    "copies the multi-assembly Fixture's libraries into Dependencies with siblings off (--no-siblings), referenced with a HintPath, which passes the Round-trip",
    async () => {
      const workDirectory = await scratch();

      const result = await roundTrip(
        "multi-assembly",
        async (assemblyPath, outputDirectory) => {
          const reconstruction = await reconstruct(
            assemblyPath,
            outputDirectory,
            { siblings: false },
          );
          if (!reconstruction.accepted || reconstruction.outcome !== "full") {
            throw new Error("Not a Full Reconstruction.");
          }
        },
        { workDirectory },
      );

      expect(result.passed, formatRoundTrip(result)).toBe(true);
      const recovered = join(workDirectory, "recovered");
      const { assemblyPath } = await buildFixture("multi-assembly");
      const beside = (file: string) => join(dirname(assemblyPath), file);
      expect((await readdir(recovered)).sort()).toEqual([
        "Dependencies",
        "MultiAssembly",
        "MultiAssembly.sln",
        "xray-report.json",
      ]);
      expect(await readdir(join(recovered, "Dependencies"))).toEqual(
        expect.arrayContaining(["Inventory.dll", "Pricing.dll"]) as unknown,
      );
      // Copied byte for byte.
      expect(
        await readFile(join(recovered, "Dependencies", "Pricing.dll")),
      ).toEqual(await readFile(beside("Pricing.dll")));
      expect(await reportIn(recovered)).toMatchObject({
        outcome: "full",
        inputs: { options: { siblings: false } },
        solution: {
          projects: [
            {
              projectPath: "MultiAssembly/MultiAssembly.csproj",
              projectReferences: [],
              binaryReferences: [
                "Dependencies/Inventory.dll",
                "Dependencies/Pricing.dll",
              ],
            },
          ],
        },
        dependencies: expect.arrayContaining([
          expect.objectContaining({
            reference: expect.objectContaining({
              name: "Pricing",
            }) as unknown,
            resolution: "copied-binary",
            copiedTo: "Dependencies/Pricing.dll",
            path: beside("Pricing.dll"),
          }),
        ]) as unknown,
        // Still run, to look its references up as NuGet packages.
        timings: { resolveDependencies: expect.any(Number) as unknown },
      });
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it(
    "makes a Full Reconstruction of the copied-binary Fixture, copying the third party's library into Dependencies rather than reconstructing it, which passes the Round-trip",
    async () => {
      const workDirectory = await scratch();

      const result = await roundTrip("copied-binary", xray, { workDirectory });

      expect(result.passed, formatRoundTrip(result)).toBe(true);
      expect(result.runs.length).toBeGreaterThan(0);
      const recovered = join(workDirectory, "recovered");
      const { assemblyPath } = await buildFixture("copied-binary");
      const vendor = join(dirname(assemblyPath), "Kestrelwood.Checksums.dll");
      const report = (await reportIn(recovered)) as XrayReport;
      expect(report).toMatchObject({
        outcome: "full",
        reasons: [],
        solution: {
          projects: [
            {
              assemblyName: "CopiedBinary",
              projectReferences: [],
              packageReferences: [],
              binaryReferences: ["Dependencies/Kestrelwood.Checksums.dll"],
            },
          ],
          files: expect.arrayContaining([
            "Dependencies/Kestrelwood.Checksums.dll",
          ]) as unknown,
        },
      });
      // Only the program is reconstructed.
      expect(report.solution.projects).toHaveLength(1);
      expect(report.dependencies).toEqual([
        {
          reference: {
            name: "Kestrelwood.Checksums",
            version: "2.3.1.0",
            culture: null,
            publicKeyToken: "51ca75d1f3633191",
          },
          referencedBy: ["CopiedBinary"],
          resolution: "copied-binary",
          package: null,
          projectPath: null,
          copiedTo: "Dependencies/Kestrelwood.Checksums.dll",
          path: vendor,
          reason: `No NuGet package was found to hold it. ${vendor}, beside the input, is strong-named with a key (public key token 51ca75d1f3633191), so it is a third party's, not the application's own: it is copied, not reconstructed, into the Recovered Solution's Dependencies folder, and referenced with a HintPath.`,
        },
        expect.objectContaining({
          reference: expect.objectContaining({
            name: "System.Console",
          }) as unknown,
          resolution: "framework",
        }),
        expect.objectContaining({
          reference: expect.objectContaining({
            name: "System.Runtime",
          }) as unknown,
          resolution: "framework",
        }),
      ]);
      // Looked up as a package first; no package holds it.
      expect(report.packages).toMatchObject([
        { reference: { name: "Kestrelwood.Checksums" }, package: null },
      ]);
      expect(
        await readFile(
          join(recovered, "Dependencies", "Kestrelwood.Checksums.dll"),
        ),
      ).toEqual(await readFile(vendor));
      expect(
        await readFile(
          join(recovered, "CopiedBinary", "CopiedBinary.csproj"),
          "utf8",
        ),
      ).toContain(
        [
          '    <Reference Include="Kestrelwood.Checksums">',
          "      <HintPath>..\\Dependencies\\Kestrelwood.Checksums.dll</HintPath>",
          "    </Reference>",
        ].join("\n"),
      );
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it(
    "reports the cyclic-reference Fixture's cycle rather than crashing on it, leaving out the reference that closes it, a Partial Reconstruction",
    async () => {
      const { assemblyPath } = await buildFixture("cyclic-reference");
      const output = join(await scratch(), "out");

      const reconstruction = await reconstruct(assemblyPath, output);

      const message =
        "CyclicReference references Plugin references CyclicReference, a cycle projects cannot have. The reference from Plugin to CyclicReference is left out, so Plugin does not build.";
      expect(reconstruction).toMatchObject({
        accepted: true,
        outcome: "partial",
        siblingProblems: [
          {
            kind: "cyclic-reference",
            cycle: ["CyclicReference", "Plugin", "CyclicReference"],
            omitted: { from: "Plugin", to: "CyclicReference" },
            message,
          },
        ],
        solution: {
          projects: [
            {
              projectPath: "CyclicReference/CyclicReference.csproj",
              projectReferences: ["Plugin/Plugin.csproj"],
            },
            { projectPath: "Plugin/Plugin.csproj", projectReferences: [] },
          ],
        },
      });
      // Only the project that lost its reference fails to build.
      const errors =
        reconstruction.accepted &&
        reconstruction.reasons[0]?.kind === "build-failed"
          ? reconstruction.reasons[0].errors
          : [];
      expect(errors.length).toBeGreaterThan(0);
      expect(new Set(errors.map(({ project }) => project))).toEqual(
        new Set(["Plugin/Plugin.csproj"]),
      );
      expect(await reportIn(output)).toMatchObject({
        outcome: "partial",
        siblingProblems: [{ kind: "cyclic-reference", message }],
      });
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it(
    "reconstructs the multi-assembly Fixture from its folder, reporting a library there twice, as a .dll and an .exe, and reconstructing the .dll",
    async () => {
      const { outputDirectory } = await buildFixture("multi-assembly");
      const input = join(await scratch(), "app");
      await cp(outputDirectory, input, { recursive: true });
      await copyFile(
        join(input, "Inventory.dll"),
        join(input, "Inventory.exe"),
      );
      const output = join(await scratch(), "out");

      const reconstruction = await reconstruct(input, output);

      expect(reconstruction).toMatchObject({
        accepted: true,
        summary: { path: join(input, "MultiAssembly.dll") },
        outcome: "full",
        siblingProblems: [
          {
            kind: "duplicate-assembly-name",
            name: "Inventory",
            paths: [join(input, "Inventory.dll"), join(input, "Inventory.exe")],
            chosen: join(input, "Inventory.dll"),
          },
        ],
      });
      expect(
        reconstruction.accepted &&
          reconstruction.solution.projects.map(
            ({ assemblyPath }) => assemblyPath,
          ),
      ).toEqual([
        join(input, "MultiAssembly.dll"),
        join(input, "Inventory.dll"),
        join(input, "Pricing.dll"),
      ]);
    },
    ROUND_TRIP_TIMEOUT_MS,
  );
});
