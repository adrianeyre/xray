// These run the real engine, built by the global setup (../engine/build-engine.ts),
// and the real `dotnet build`, on the real Fixtures: NuGet packages.
// reconstruct-engine.testing.ts holds what these files share.

import { copyFile, cp, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  buildFixture,
  formatRoundTrip,
  restoreFixture,
  roundTrip,
} from "@xray/fixtures";
import { afterEach, describe, expect, it } from "vitest";

import { defaultGlobalPackagesFolder } from "./package-sources.js";
import { reconstruct } from "./reconstruct.js";
import type { XrayReport } from "./xray-report.js";
import {
  ROUND_TRIP_TIMEOUT_MS,
  removeScratch,
  scratch,
  reportIn,
  xray,
} from "./reconstruct-engine.testing.js";

afterEach(removeScratch);

describe("reconstruct (against the real engine): NuGet packages", () => {
  describe("the nuget-dependencies Fixture", () => {
    const newtonsoft = {
      name: "Newtonsoft.Json",
      version: "13.0.0.0",
      culture: null,
      publicKeyToken: "30ad4fe6b2a6aeed",
    };
    const serilog = {
      name: "Serilog",
      version: "2.0.0.0",
      culture: null,
      publicKeyToken: "24c2f752a8e58a10",
    };
    /** A `fetch` that must not be called, recording each time it is. */
    const forbiddenFetch = () => {
      const calls: string[] = [];
      const fetch: typeof globalThis.fetch = (input) => {
        calls.push(String(input));
        return Promise.reject(new Error("No network calls are allowed."));
      };
      return { calls, fetch };
    };

    it(
      "makes a Full Reconstruction, referencing Newtonsoft.Json and Serilog as packages from the global-packages cache, not as Sibling Assemblies, which passes the Round-trip",
      async () => {
        await restoreFixture("nuget-dependencies");
        const workDirectory = await scratch();

        const result = await roundTrip("nuget-dependencies", xray, {
          workDirectory,
        });

        expect(result.passed, formatRoundTrip(result)).toBe(true);
        expect(result.runs.length).toBeGreaterThan(0);
        const recovered = join(workDirectory, "recovered");
        const { assemblyPath } = await buildFixture("nuget-dependencies");
        const report = (await reportIn(recovered)) as XrayReport;
        const chosen = (id: string, version: string, file: string) => ({
          id,
          version,
          source: "global-packages",
          file,
          matchesCopyBeside: true,
        });
        expect(report).toMatchObject({
          outcome: "full",
          inputs: { options: { offline: false } },
          packages: [
            {
              reference: newtonsoft,
              referencedBy: ["NuGetDependencies"],
              package: chosen(
                "Newtonsoft.Json",
                "13.0.3",
                "lib/net6.0/Newtonsoft.Json.dll",
              ),
              searched: ["global-packages"],
              reason: `Newtonsoft.Json 13.0.3, in the global-packages cache, holds Newtonsoft.Json 13.0.0.0, public key token 30ad4fe6b2a6aeed as lib/net6.0/Newtonsoft.Json.dll, the very file beside the input (${join(dirname(assemblyPath), "Newtonsoft.Json.dll")}). ${join(dirname(assemblyPath), "NuGetDependencies.deps.json")} says the application's Newtonsoft.Json is from Newtonsoft.Json 13.0.3.`,
            },
            {
              reference: serilog,
              referencedBy: ["NuGetDependencies"],
              package: chosen("Serilog", "3.1.1", "lib/net7.0/Serilog.dll"),
              searched: ["global-packages"],
            },
          ],
          solution: {
            projects: [
              {
                projectPath: "NuGetDependencies/NuGetDependencies.csproj",
                projectReferences: [],
                packageReferences: [
                  { id: "Newtonsoft.Json", version: "13.0.3" },
                  { id: "Serilog", version: "3.1.1" },
                ],
              },
            ],
          },
        });
        // Neither package is a Sibling Assembly, though both are beside it.
        expect(report.solution.projects).toHaveLength(1);
        expect(
          await readFile(
            join(recovered, "NuGetDependencies", "NuGetDependencies.csproj"),
            "utf8",
          ),
        ).toContain(
          [
            "  <ItemGroup>",
            "    <!-- NuGet packages, each holding an assembly the original references. -->",
            '    <PackageReference Include="Newtonsoft.Json" Version="13.0.3" />',
            '    <PackageReference Include="Serilog" Version="3.1.1" />',
            "  </ItemGroup>",
          ].join("\n"),
        );
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it(
      "with offline, asks nuget.org nothing, finding the packages in the global-packages cache and building from it alone, a Full Reconstruction",
      async () => {
        await restoreFixture("nuget-dependencies");
        const { assemblyPath } = await buildFixture("nuget-dependencies");
        const output = join(await scratch(), "out");
        const { calls, fetch } = forbiddenFetch();

        const reconstruction = await reconstruct(assemblyPath, output, {
          offline: true,
          nugetOrg: { fetch },
        });

        expect(calls).toEqual([]);
        expect(reconstruction).toMatchObject({
          accepted: true,
          outcome: "full",
          offline: true,
          packages: [
            {
              package: { id: "Newtonsoft.Json", source: "global-packages" },
              searched: ["global-packages"],
            },
            {
              package: { id: "Serilog", source: "global-packages" },
              searched: ["global-packages"],
            },
          ],
        });
        const build = reconstruction.accepted ? reconstruction.build : null;
        // Restored from the cache alone, with no audit asking the feed.
        expect(build?.output).not.toMatch(/NU1900|api\.nuget\.org/);
        expect(await reportIn(output)).toMatchObject({
          inputs: { options: { offline: true } },
        });
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it(
      "with offline and an empty global-packages cache, asks nuget.org nothing, finds no package, and says nuget.org was not asked",
      async () => {
        const { assemblyPath } = await buildFixture("nuget-dependencies");
        const globalPackagesFolder = await scratch();
        const output = join(await scratch(), "out");
        const { calls, fetch } = forbiddenFetch();

        const reconstruction = await reconstruct(assemblyPath, output, {
          offline: true,
          globalPackagesFolder,
          nugetOrg: { fetch },
          siblings: false,
          build: false,
        });

        expect(calls).toEqual([]);
        expect(reconstruction).toMatchObject({
          accepted: true,
          packages: [
            {
              reference: newtonsoft,
              package: null,
              searched: ["global-packages"],
              reason: `No package holds Newtonsoft.Json 13.0.0.0, public key token 30ad4fe6b2a6aeed. ${join(dirname(assemblyPath), "NuGetDependencies.deps.json")} says the application's Newtonsoft.Json is from Newtonsoft.Json 13.0.3. There is no package named Newtonsoft.Json in the global-packages cache. nuget.org was not asked (--offline).`,
            },
            {
              reference: serilog,
              package: null,
              searched: ["global-packages"],
            },
          ],
          solution: { projects: [{ packageReferences: [] }] },
        });
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it(
      "finds the packages on nuget.org when the global-packages cache has none, downloading only the version each copy beside it names, and sending only package ids and versions",
      async () => {
        await restoreFixture("nuget-dependencies");
        const { assemblyPath } = await buildFixture("nuget-dependencies");
        const cache = defaultGlobalPackagesFolder();
        const output = join(await scratch(), "out");
        const sent: { url: string; method: string; body: unknown }[] = [];
        // nuget.org's V3 API, serving the .nupkgs the real cache holds.
        const fetch: typeof globalThis.fetch = async (input, init) => {
          const url = String(input);
          sent.push({
            url,
            method: init?.method ?? "GET",
            body: init?.body ?? null,
          });
          if (url === "https://api.nuget.test/v3/index.json") {
            return Response.json({
              resources: [
                {
                  "@id": "https://api.nuget.test/flat/",
                  "@type": "PackageBaseAddress/3.0.0",
                },
              ],
            });
          }
          const versions =
            /^https:\/\/api\.nuget\.test\/flat\/([^/]+)\/index\.json$/.exec(
              url,
            );
          if (versions !== null) {
            return Response.json({
              versions: (
                await readdir(join(cache, versions[1] as string))
              ).sort(),
            });
          }
          const nupkg =
            /^https:\/\/api\.nuget\.test\/flat\/([^/]+)\/([^/]+)\/[^/]+\.nupkg$/.exec(
              url,
            );
          if (nupkg !== null) {
            const [, id, version] = nupkg as unknown as [
              string,
              string,
              string,
            ];
            return new Response(
              await readFile(
                join(cache, id, version, `${id}.${version}.nupkg`),
              ),
            );
          }
          return new Response(null, { status: 404 });
        };

        const reconstruction = await reconstruct(assemblyPath, output, {
          globalPackagesFolder: await scratch(),
          nugetOrg: {
            serviceIndex: "https://api.nuget.test/v3/index.json",
            fetch,
          },
          build: false,
        });

        expect(sent).toEqual(
          [
            "https://api.nuget.test/v3/index.json",
            "https://api.nuget.test/flat/newtonsoft.json/index.json",
            "https://api.nuget.test/flat/newtonsoft.json/13.0.3/newtonsoft.json.13.0.3.nupkg",
            "https://api.nuget.test/flat/serilog/index.json",
            "https://api.nuget.test/flat/serilog/3.1.1/serilog.3.1.1.nupkg",
          ].map((url) => ({ url, method: "GET", body: null })),
        );
        expect(reconstruction).toMatchObject({
          accepted: true,
          offline: false,
          packages: [
            {
              package: {
                id: "Newtonsoft.Json",
                version: "13.0.3",
                source: "nuget.org",
                matchesCopyBeside: true,
              },
              searched: ["global-packages", "nuget.org"],
            },
            {
              package: {
                id: "Serilog",
                version: "3.1.1",
                source: "nuget.org",
                matchesCopyBeside: true,
              },
              searched: ["global-packages", "nuget.org"],
            },
          ],
          solution: {
            projects: [
              {
                packageReferences: [
                  { id: "Newtonsoft.Json", version: "13.0.3" },
                  { id: "Serilog", version: "3.1.1" },
                ],
              },
            ],
          },
        });
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it(
      "chooses deterministically of several versions holding the same assembly, the one holding the very file beside the input, else the highest, and explains it in the report",
      async () => {
        await restoreFixture("nuget-dependencies");
        const { assemblyPath, outputDirectory } =
          await buildFixture("nuget-dependencies");
        const real = defaultGlobalPackagesFolder();
        // A cache holding the real 13.0.3, and a higher 13.0.9 whose
        // lib/net6.0 is another build of the same assembly, 13.0.0.0.
        const cache = await scratch();
        for (const [id, version] of [
          ["newtonsoft.json", "13.0.3"],
          ["serilog", "3.1.1"],
        ] as const) {
          await cp(join(real, id, version), join(cache, id, version), {
            recursive: true,
          });
        }
        const higher = join(cache, "newtonsoft.json", "13.0.9");
        await cp(join(real, "newtonsoft.json", "13.0.3"), higher, {
          recursive: true,
        });
        await copyFile(
          join(higher, "lib", "netstandard2.0", "Newtonsoft.Json.dll"),
          join(higher, "lib", "net6.0", "Newtonsoft.Json.dll"),
        );
        const { fetch } = forbiddenFetch();
        const options = {
          globalPackagesFolder: cache,
          nugetOrg: { fetch },
          build: false,
        } as const;

        // Beside its packages' assemblies, as built.
        const beside = await reconstruct(
          assemblyPath,
          join(await scratch(), "out"),
          options,
        );
        // Alone in a folder, with no copy beside it to compare with.
        const alone = join(await scratch(), "NuGetDependencies.dll");
        await copyFile(assemblyPath, alone);
        const without = await reconstruct(
          alone,
          join(await scratch(), "out"),
          options,
        );

        const lookups = (reconstruction: typeof beside) =>
          reconstruction.accepted ? reconstruction.packages : [];
        const [withCopy] = lookups(beside);
        const [withoutCopy] = lookups(without);
        expect(withCopy?.package?.version).toBe("13.0.3");
        expect(withCopy?.candidates.map(({ version }) => version)).toEqual([
          "13.0.3",
          "13.0.9",
        ]);
        expect(withCopy?.reason).toBe(
          `2 versions of Newtonsoft.Json in the global-packages cache hold Newtonsoft.Json 13.0.0.0, public key token 30ad4fe6b2a6aeed: 13.0.3, 13.0.9. 13.0.3 is chosen, as its lib/net6.0/Newtonsoft.Json.dll is the very file beside the input (${join(outputDirectory, "Newtonsoft.Json.dll")}). ${join(outputDirectory, "NuGetDependencies.deps.json")} says the application's Newtonsoft.Json is from Newtonsoft.Json 13.0.3.`,
        );
        expect(withoutCopy?.package?.version).toBe("13.0.9");
        expect(withoutCopy?.reason).toBe(
          "2 versions of Newtonsoft.Json in the global-packages cache hold Newtonsoft.Json 13.0.0.0, public key token 30ad4fe6b2a6aeed: 13.0.9, 13.0.3. 13.0.9 is chosen, as it is the highest: the likeliest to be what the application was built with, and the least likely to be older than another package needs.",
        );
        // The report explains the choice as the Reconstruction made it.
        const report = (await reportIn(
          beside.accepted ? beside.solution.directory : "",
        )) as XrayReport;
        expect(report.packages[0]?.reason).toBe(withCopy?.reason);
        expect(report.packages[0]?.candidates).toEqual(withCopy?.candidates);
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it(
      "finds an assembly in the package its .deps.json names, though the package is named otherwise than the assembly",
      async () => {
        await restoreFixture("nuget-dependencies");
        const { outputDirectory } = await buildFixture("nuget-dependencies");
        const real = defaultGlobalPackagesFolder();
        // The app as built, but its .deps.json saying Serilog.dll came from
        // a package named Acme.Logging, which the cache holds, and holds
        // under no other name: Serilog 3.1.1's, as it is.
        const input = await scratch();
        for (const file of [
          "NuGetDependencies.dll",
          "Newtonsoft.Json.dll",
          "Serilog.dll",
        ]) {
          await copyFile(join(outputDirectory, file), join(input, file));
        }
        const deps = await readFile(
          join(outputDirectory, "NuGetDependencies.deps.json"),
          "utf8",
        );
        expect(deps).toContain('"Serilog/3.1.1"');
        await writeFile(
          join(input, "NuGetDependencies.deps.json"),
          deps.replaceAll('"Serilog/3.1.1"', '"Acme.Logging/3.1.1"'),
        );
        const cache = await scratch();
        await cp(
          join(real, "newtonsoft.json", "13.0.3"),
          join(cache, "newtonsoft.json", "13.0.3"),
          { recursive: true },
        );
        const renamed = join(cache, "acme.logging", "3.1.1");
        await cp(join(real, "serilog", "3.1.1", "lib"), join(renamed, "lib"), {
          recursive: true,
        });
        await writeFile(join(renamed, "acme.logging.3.1.1.nupkg.sha512"), "");
        const { calls, fetch } = forbiddenFetch();

        const reconstruction = await reconstruct(
          join(input, "NuGetDependencies.dll"),
          join(await scratch(), "out"),
          { globalPackagesFolder: cache, nugetOrg: { fetch }, build: false },
        );

        expect(calls).toEqual([]);
        expect(reconstruction).toMatchObject({
          accepted: true,
          packages: [
            { reference: newtonsoft, package: { id: "Newtonsoft.Json" } },
            {
              reference: serilog,
              package: {
                id: "Acme.Logging",
                version: "3.1.1",
                source: "global-packages",
                file: "lib/net7.0/Serilog.dll",
                matchesCopyBeside: true,
              },
              searched: ["global-packages"],
              reason: `Acme.Logging 3.1.1, in the global-packages cache, holds Serilog 2.0.0.0, public key token 24c2f752a8e58a10 as lib/net7.0/Serilog.dll, the very file beside the input (${join(input, "Serilog.dll")}). ${join(input, "NuGetDependencies.deps.json")} says the application's Serilog is from Acme.Logging 3.1.1.`,
            },
          ],
          dependencies: expect.arrayContaining([
            expect.objectContaining({
              reference: serilog,
              resolution: "nuget-package",
              package: { id: "Acme.Logging", version: "3.1.1" },
            }),
          ]),
          solution: {
            projects: [
              {
                packageReferences: [
                  { id: "Newtonsoft.Json", version: "13.0.3" },
                  { id: "Acme.Logging", version: "3.1.1" },
                ],
              },
            ],
          },
        });
      },
      ROUND_TRIP_TIMEOUT_MS,
    );
  });

  it(
    "writes the arithmetic Fixture's Recovered Solution without building it when building is skipped",
    async () => {
      const { assemblyPath } = await buildFixture("arithmetic");
      const output = join(await scratch(), "out");

      const reconstruction = await reconstruct(assemblyPath, output, {
        build: false,
      });

      expect(reconstruction).toMatchObject({
        accepted: true,
        build: null,
        outcome: "unverified",
        reasons: [],
      });
      expect(await reportIn(output)).toMatchObject({
        outcome: "unverified",
        inputs: { options: { build: false, run: false } },
        build: null,
        timings: { build: null },
      });
      expect((await readdir(join(output, "Arithmetic"))).sort()).toEqual([
        "Arithmetic.csproj",
        "Program.cs",
        "Properties",
      ]);
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it(
    "reconstructs the obfuscated Fixture as it is, flagged as obfuscated in the report and warned of, without renaming anything back or decoding any string",
    async () => {
      const { assemblyPath } = await buildFixture("obfuscated");
      const output = join(await scratch(), "out");

      const reconstruction = await reconstruct(assemblyPath, output);

      // Every stage ran, as for any Assembly.
      expect(reconstruction).toMatchObject({
        accepted: true,
        summary: { obfuscation: { status: "obfuscated" } },
        solution: {
          solutionPath: "Obfuscated.sln",
          projectPath: "Obfuscated/Obfuscated.csproj",
        },
        build: { succeeded: false },
      });
      if (!reconstruction.accepted) {
        expect.unreachable();
      }
      const indicators = reconstruction.summary.obfuscation.indicators;
      const report = (await reportIn(output)) as XrayReport;
      expect(report.obfuscated).toBe(true);
      expect(report.inspect.obfuscation).toEqual({
        status: "obfuscated",
        indicators,
      });
      expect(report.solution.projects).toMatchObject([
        { obfuscation: { status: "obfuscated", indicators } },
      ]);
      expect(report.warnings).toEqual([
        {
          kind: "obfuscated",
          assemblyPath,
          message: `Obfuscated.dll is likely obfuscated. ${indicators.map(({ message }) => message).join(" ")} It was reconstructed as it is, not deobfuscated: Obfuscated's names and strings are the obfuscator's.`,
        },
      ]);

      // The C# has the names Obfuscar gave: no type, file or member is
      // named as its source named them, and no string is decoded.
      const sources = reconstruction.solution.files.filter((file) =>
        file.endsWith(".cs"),
      );
      const code = (
        await Promise.all(
          sources.map((file) => readFile(join(output, file), "utf8")),
        )
      ).join("\n");
      for (const name of [
        "Recipes",
        "Kitchen",
        "Cookbook",
        "ICookbook",
        "Recipe",
        "RecipeNotFoundException",
        "Ingredient",
        "Unit",
        "Grams",
        "PerServing",
        "MostServings",
        "Title",
      ]) {
        expect(code).not.toMatch(new RegExp(`\\b${name}\\b`));
        expect(sources.join("\n")).not.toContain(name);
      }
      for (const text of [
        "Usage: Obfuscated",
        "There is no recipe for",
        "Servings must be",
        "pancakes",
        "flour",
      ]) {
        expect(code).not.toContain(text);
      }
      // Its strings are fetched as Obfuscar left them: from its decoder's type, decoding bytes.
      expect(code).toContain("Encoding.UTF8.GetString(");
      expect(sources).toContainEqual(
        expect.stringMatching(/^Obfuscated\/_PrivateImplementationDetails_\{/),
      );
      // So it is Partial: C# cannot declare what Obfuscar named alike, as
      // two fields of one type both A.
      expect(reconstruction.outcome).toBe("partial");
      expect(
        reconstruction.build?.diagnostics.filter(
          ({ severity }) => severity === "error",
        ),
      ).toContainEqual(expect.objectContaining({ code: "CS0102" }));
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  describe("the microsoft-packages Fixture", () => {
    const microsofts = (name: string, version: string, key: string) => ({
      name,
      version,
      culture: null,
      publicKeyToken: key,
    });
    const versioning = microsofts(
      "NuGet.Versioning",
      "7.3.0.0",
      "31bf3856ad364e35",
    );
    const immutable = microsofts(
      "System.Collections.Immutable",
      "9.0.0.0",
      "b03f5f7f11d50a3a",
    );
    const commandLine = microsofts(
      "System.CommandLine",
      "2.0.5.0",
      "31bf3856ad364e35",
    );
    const packaged = [versioning.name, immutable.name, commandLine.name];
    /** The .NET 8 reference assemblies, wherever this machine has them. */
    const net8 = String.raw`Microsoft\.NETCore\.App\.Ref 8\.0\.\d+, the reference assemblies of \.NET 8\.0,`;

    it(
      "makes a Full Reconstruction, referencing Microsoft's packages .NET 8 does not provide as packages, and leaving what it provides to it, unlooked-up, which passes the Round-trip",
      async () => {
        await restoreFixture("microsoft-packages");
        const workDirectory = await scratch();

        const result = await roundTrip("microsoft-packages", xray, {
          workDirectory,
        });

        expect(result.passed, formatRoundTrip(result)).toBe(true);
        expect(result.runs.length).toBeGreaterThan(0);
        const recovered = join(workDirectory, "recovered");
        const report = (await reportIn(recovered)) as XrayReport;
        const fromCache = (id: string, version: string) => ({
          id,
          version,
          source: "global-packages",
          file: `lib/net8.0/${id}.dll`,
          matchesCopyBeside: true,
        });
        expect(report).toMatchObject({
          outcome: "full",
          // Only the three are looked up as packages: nothing .NET 8 provides.
          packages: [
            {
              reference: versioning,
              package: fromCache("NuGet.Versioning", "7.3.0"),
            },
            {
              reference: immutable,
              package: fromCache("System.Collections.Immutable", "9.0.0"),
            },
            {
              reference: commandLine,
              package: fromCache("System.CommandLine", "2.0.5"),
            },
          ],
          solution: {
            projects: [
              {
                projectPath: "MicrosoftPackages/MicrosoftPackages.csproj",
                projectReferences: [],
                packageReferences: [
                  { id: "NuGet.Versioning", version: "7.3.0" },
                  { id: "System.Collections.Immutable", version: "9.0.0" },
                  { id: "System.CommandLine", version: "2.0.5" },
                ],
              },
            ],
          },
        });
        expect(report.packages).toHaveLength(3);
        expect(report.solution.projects).toHaveLength(1);
        const dependencies = report.dependencies;
        expect(
          dependencies.map(({ reference, resolution }) =>
            packaged.includes(reference.name)
              ? `${reference.name}: ${resolution}`
              : resolution,
          ),
        ).toEqual(
          dependencies.map(({ reference }) =>
            packaged.includes(reference.name)
              ? `${reference.name}: nuget-package`
              : "framework",
          ),
        );
        expect(
          dependencies.find(
            ({ reference }) => reference.name === "System.Runtime",
          ),
        ).toMatchObject({
          resolution: "framework",
          reason: expect.stringMatching(
            new RegExp(
              String.raw`^System\.Runtime 8\.0\.0\.0 is signed with one of Microsoft's keys \(public key token b03f5f7f11d50a3a\), and net8\.0, the target framework of MicrosoftPackages, provides it: ${net8} holds System\.Runtime 8\.0\.0\.0\. It is left to the target framework\.$`,
            ),
          ) as unknown,
        });
        expect(
          dependencies.find(
            ({ reference }) => reference.name === immutable.name,
          )?.reason,
        ).toMatch(
          new RegExp(
            String.raw`^System\.Collections\.Immutable 9\.0\.0\.0 is signed with one of Microsoft's keys \(public key token b03f5f7f11d50a3a\), but net8\.0, the target framework of MicrosoftPackages, does not provide it: ${net8} holds System\.Collections\.Immutable only at 8\.0\.0\.0, older than 9\.0\.0\.0\. So it is one of Microsoft's packages, looked up as any other, though never reconstructed as a Sibling Assembly\. System\.Collections\.Immutable 9\.0\.0, in the global-packages cache, holds `,
          ),
        );
        expect(
          dependencies.find(
            ({ reference }) => reference.name === commandLine.name,
          )?.reason,
        ).toMatch(
          new RegExp(
            String.raw`does not provide it: ${net8} holds no assembly named System\.CommandLine\. `,
          ),
        );
        expect(
          await readFile(
            join(recovered, "MicrosoftPackages", "MicrosoftPackages.csproj"),
            "utf8",
          ),
        ).toContain(
          [
            "  <ItemGroup>",
            "    <!-- NuGet packages, each holding an assembly the original references. -->",
            '    <PackageReference Include="NuGet.Versioning" Version="7.3.0" />',
            '    <PackageReference Include="System.Collections.Immutable" Version="9.0.0" />',
            '    <PackageReference Include="System.CommandLine" Version="2.0.5" />',
            "  </ItemGroup>",
          ].join("\n"),
        );
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it(
      "offline, with an empty global-packages cache, still tells .NET 8's own assemblies from the .NET SDK's packs, asking nuget.org nothing, and copies Microsoft's packages beside it rather than reconstruct them",
      async () => {
        const { assemblyPath, outputDirectory } =
          await buildFixture("microsoft-packages");
        const calls: string[] = [];
        const fetch: typeof globalThis.fetch = (input) => {
          calls.push(String(input));
          return Promise.reject(new Error("No network calls are allowed."));
        };

        const reconstruction = await reconstruct(
          assemblyPath,
          join(await scratch(), "out"),
          {
            offline: true,
            globalPackagesFolder: await scratch(),
            nugetOrg: { fetch },
            build: false,
          },
        );

        expect(calls).toEqual([]);
        if (!reconstruction.accepted) {
          throw new Error(reconstruction.classification.explanation);
        }
        expect(
          reconstruction.packages.map(({ reference, package: found }) => [
            reference.name,
            found,
          ]),
        ).toEqual(packaged.map((name) => [name, null]));
        expect(reconstruction.solution.projects).toHaveLength(1);
        expect(
          reconstruction.dependencies
            .filter(({ resolution }) => resolution !== "framework")
            .map(({ reference, resolution, copiedTo }) => [
              reference.name,
              resolution,
              copiedTo,
            ]),
        ).toEqual(
          packaged.map((name) => [
            name,
            "copied-binary",
            `Dependencies/${name}.dll`,
          ]),
        );
        expect(
          reconstruction.dependencies.find(
            ({ reference }) => reference.name === commandLine.name,
          )?.reason,
        ).toContain(
          `${join(outputDirectory, "System.CommandLine.dll")}, beside the input, is Microsoft's, not the application's own: it is copied, not reconstructed,`,
        );
      },
      ROUND_TRIP_TIMEOUT_MS,
    );
  });
});
