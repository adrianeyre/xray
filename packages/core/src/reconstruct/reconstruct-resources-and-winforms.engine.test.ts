// These run the real engine, built by the global setup (../engine/build-engine.ts),
// and the real `dotnet build`, on the real Fixtures: resources and Windows Forms.
// reconstruct-engine.testing.ts holds what these files share.

import { existsSync } from "node:fs";
import { cp, readdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  buildFixture,
  FIXTURES_DIRECTORY,
  formatRoundTrip,
  roundTrip,
  type Reconstruct,
} from "@xray/fixtures";
import { afterEach, describe, expect, it } from "vitest";

import { startEngine } from "../engine/engine-client.js";
import { reconstruct } from "./reconstruct.js";
import {
  ROUND_TRIP_TIMEOUT_MS,
  removeScratch,
  scratch,
  reportIn,
  xray,
  xrayWithoutPdb,
} from "./reconstruct-engine.testing.js";

afterEach(removeScratch);

describe("reconstruct (against the real engine): resources and Windows Forms", () => {
  describe("the resources Fixture", () => {
    /** A copy of its build output, satellite assemblies and all, without its PDB. */
    async function resourcesWithoutPdb(assemblyPath: string): Promise<string> {
      const copy = join(await scratch(), "app");
      await cp(dirname(assemblyPath), copy, {
        recursive: true,
        filter: (source) => !/\.pdb$/i.test(source),
      });
      return join(copy, basename(assemblyPath));
    }

    /** Each resource of an Assembly's manifest, by name, and whether it is public, as the engine reads it. */
    async function manifestOf(
      path: string,
    ): Promise<{ name: string; culture: unknown; resources: string[] }> {
      const engine = await startEngine();
      try {
        const { assembly, resources } = (await engine.request("resources", {
          path,
        })) as {
          assembly: { name: string; culture: unknown };
          resources: { name: string; public: boolean }[];
        };
        return {
          name: assembly.name,
          culture: assembly.culture,
          resources: resources
            .map(
              (resource) =>
                `${resource.name} (${resource.public ? "public" : "private"})`,
            )
            .sort(),
        };
      } finally {
        await engine.stop();
      }
    }

    it.each([
      ["with its PDB", xray],
      [
        "without its PDB",
        (async (assemblyPath, outputDirectory) =>
          xray(
            await resourcesWithoutPdb(assemblyPath),
            outputDirectory,
          )) satisfies Reconstruct,
      ],
    ])(
      "makes a Full Reconstruction of it %s, which passes the Round-trip: every resource reads back the same at runtime, the satellite assemblies' too",
      async (_, reconstruction) => {
        const result = await roundTrip("resources", reconstruction);

        expect(result.passed, formatRoundTrip(result)).toBe(true);
        expect(result.runs.length).toBeGreaterThan(0);
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it(
      "rebuilds an Assembly, and French and German satellite assemblies, whose manifests name every resource as the original's do, each as public or private as it was",
      async () => {
        const original = await buildFixture("resources");
        const work = await scratch();
        const result = await roundTrip("resources", xray, {
          workDirectory: work,
        });
        expect(result.passed, formatRoundTrip(result)).toBe(true);
        const [rebuilt] = (
          await readdir(join(work, "rebuilt", "bin"), {
            withFileTypes: true,
            recursive: true,
          })
        )
          .filter((entry) => entry.isFile() && entry.name === "Phrasebook.dll")
          .map((entry) => entry.parentPath);

        for (const relative of [
          "Phrasebook.dll",
          join("de", "Phrasebook.resources.dll"),
          join("fr", "Phrasebook.resources.dll"),
        ]) {
          expect(
            await manifestOf(join(rebuilt as string, relative)),
            relative,
          ).toEqual(await manifestOf(join(original.outputDirectory, relative)));
        }
        expect((await manifestOf(original.assemblyPath)).resources).toContain(
          "Phrasebook.Secret (private)",
        );
        expect(existsSync(join(rebuilt as string, "es"))).toBe(false);
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it(
      "writes each .resources file of strings, byte[]s and streams as a .resx, beside its type's file where one is named after it, each satellite assembly's beside it, and embeds the rest as they are, warning of the .resources file it keeps",
      async () => {
        const { assemblyPath } = await buildFixture("resources");
        const output = join(await scratch(), "out");

        const reconstruction = await reconstruct(assemblyPath, output, {
          build: false,
        });

        expect(reconstruction.accepted).toBe(true);
        if (!reconstruction.accepted) {
          return;
        }
        const [project] = reconstruction.solution.projects;
        expect(
          project?.resources.map(({ name, culture, recoveredAs, path }) => [
            name,
            culture,
            recoveredAs,
            path,
          ]),
        ).toEqual([
          [
            "Phrasebook.Images.resources",
            null,
            "resx",
            "Phrasebook/Images.resx",
          ],
          [
            "Phrasebook.Phrases.Menu.resources",
            null,
            "resx",
            "Phrasebook/Phrases/Menu.resx",
          ],
          [
            "Phrasebook.Strings.resources",
            null,
            "resx",
            "Phrasebook/Strings.resx",
          ],
          [
            "Phrasebook.Assets.flag.png",
            null,
            "file",
            "Phrasebook/Assets.flag.png",
          ],
          ["motd", null, "file", "Phrasebook/motd"],
          ["Phrasebook.Secret", null, "file", "Phrasebook/Phrasebook.Secret"],
          [
            "Phrasebook.Limits.resources",
            null,
            "file",
            "Phrasebook/Limits.resources",
          ],
          [
            "Phrasebook.Strings.de.resources",
            "de",
            "resx",
            "Phrasebook/Strings.de.resx",
          ],
          [
            "Phrasebook.Phrases.Menu.fr.resources",
            "fr",
            "resx",
            "Phrasebook/Phrases/Menu.fr.resx",
          ],
          [
            "Phrasebook.Strings.fr.resources",
            "fr",
            "resx",
            "Phrasebook/Strings.fr.resx",
          ],
          [
            "Phrasebook.Assets.notes.txt",
            "fr",
            "file",
            "Phrasebook/Assets.notes.fr.txt",
          ],
        ]);
        // Images.resx refers to the files of its byte[] and its stream.
        expect(
          await readFile(join(output, "Phrasebook", "Images", "Flag.png")),
        ).toEqual(
          await readFile(
            join(FIXTURES_DIRECTORY, "resources", "Assets", "flag.png"),
          ),
        );
        expect(
          await readFile(
            join(output, "Phrasebook", "Images", "Anthem.txt"),
            "utf8",
          ),
        ).toBe(
          await readFile(
            join(FIXTURES_DIRECTORY, "resources", "Assets", "anthem.txt"),
            "utf8",
          ),
        );
        expect(
          reconstruction.warnings.map(({ kind, message }) => [kind, message]),
        ).toEqual([
          [
            "resource-kept-as-is",
            'Phrasebook.Limits.resources, a resource of Phrasebook.dll, is embedded as it is, as Phrasebook/Limits.resources, rather than written as a .resx. Its entry "MaxPhrases" is a System.Int32, not a string, a byte[] or a stream. A .resx the .NET SDK builds holds only strings, and byte[]s and streams in files it refers to, without System.Resources.Extensions; the rebuilt Assembly holds this resource byte for byte all the same.',
          ],
        ]);
        expect(await reportIn(output)).toMatchObject({
          solution: { projects: [{ resources: project?.resources }] },
        });
      },
      ROUND_TRIP_TIMEOUT_MS,
    );
  });

  describe("the Windows Forms Fixtures", () => {
    const fixtures = [
      ["winforms", "Greeter", "Greeter.dll", "MainForm"],
      ["net48-winforms", "Stopwatch", "Stopwatch.exe", "LapForm"],
    ] as const;

    /** Every resource of an Assembly's manifest, as the engine reads it: its name, whether it is public, and its bytes. */
    async function resourcesOf(path: string): Promise<unknown> {
      const engine = await startEngine();
      try {
        return (await engine.request("resources", { path }))["resources"];
      } finally {
        await engine.stop();
      }
    }

    it.each(
      fixtures.flatMap(([fixture]) => [
        [fixture, "with its PDB", xray],
        [fixture, "without its PDB", xrayWithoutPdb],
      ]),
    )(
      "makes a Full Reconstruction of the %s Fixture %s, which passes the Round-trip: it rebuilds on every OS, and on Windows stays alive once launched",
      async (fixture, _, reconstruction) => {
        const result = await roundTrip(fixture, reconstruction);

        expect(result.passed, formatRoundTrip(result)).toBe(true);
        expect(result.smokeTest?.outcome).toBe(
          process.platform === "win32" ? "stayed-alive" : "build-only",
        );
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it.each(fixtures)(
      "rebuilds the %s Fixture's %s with every resource its form reads, its icon and image among them, byte for byte",
      async (fixture, _, assembly) => {
        const original = await buildFixture(fixture);
        const work = await scratch();
        const result = await roundTrip(fixture, xray, { workDirectory: work });
        expect(result.passed, formatRoundTrip(result)).toBe(true);
        const [rebuilt] = (
          await readdir(join(work, "rebuilt", "bin"), {
            withFileTypes: true,
            recursive: true,
          })
        )
          .filter((entry) => entry.isFile() && entry.name === assembly)
          .map((entry) => join(entry.parentPath, entry.name));

        const resources = await resourcesOf(original.assemblyPath);
        expect(resources).toMatchObject([
          { name: expect.stringMatching(/Form\.resources$/), entries: null },
        ]);
        expect(await resourcesOf(rebuilt as string)).toEqual(resources);
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it.each(fixtures)(
      "recovers the %s Fixture's form as a Form whose InitializeComponent builds it as its designer did, its resources read back by a ComponentResourceManager, in a project using Windows Forms",
      async (fixture, name, _, form) => {
        const { assemblyPath } = await buildFixture(fixture);
        const output = join(await scratch(), "out");

        const reconstruction = await reconstruct(assemblyPath, output, {
          build: false,
        });

        expect(reconstruction).toMatchObject({
          accepted: true,
          summary: { outputKind: "winforms" },
          solution: { outputType: "WinExe" },
          warnings: [{ kind: "resource-kept-as-is" }],
        });
        const code = await readFile(join(output, name, `${form}.cs`), "utf8");
        expect(code).toContain(`public class ${form} : Form\n`);
        expect(code).toContain("\tprivate void InitializeComponent()\n");
        expect(code).toContain(
          `System.ComponentModel.ComponentResourceManager resources = new System.ComponentModel.ComponentResourceManager(typeof(${name}.${form}));`,
        );
        expect(code).toContain(
          'Icon = (System.Drawing.Icon)resources.GetObject("$this.Icon");',
        );
        expect(code).toContain(
          "this.components = new System.ComponentModel.Container();",
        );
        expect(code).toContain("+= new System.EventHandler(this.");
        // A call to its base class's Dispose, not to its own.
        expect(code).toContain("\t\tbase.Dispose(disposing);\n");
        expect(
          await readFile(join(output, name, `${name}.csproj`), "utf8"),
        ).toContain("<UseWindowsForms>true</UseWindowsForms>");
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it(
      "keeps the winforms Fixture's ApplicationConfiguration as it was decompiled, for net8.0-windows7.0, which builds on any OS",
      async () => {
        const { assemblyPath } = await buildFixture("winforms");
        const output = join(await scratch(), "out");

        const reconstruction = await reconstruct(assemblyPath, output);

        expect(reconstruction).toMatchObject({
          outcome: "full",
          solution: { targetFramework: "net8.0-windows7.0" },
        });
        if (!reconstruction.accepted) {
          return;
        }
        expect(reconstruction.solution.files).toContain(
          "Greeter/ApplicationConfiguration.cs",
        );
        const project = await readFile(
          join(output, "Greeter", "Greeter.csproj"),
          "utf8",
        );
        expect(project).toContain(
          "<EnableWindowsTargeting>true</EnableWindowsTargeting>",
        );
        expect(project).toContain(
          '<Target Name="KeepDecompiledApplicationConfiguration" AfterTargets="ResolveTargetingPackAssets">',
        );
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it(
      "rebuilds the net48-winforms Fixture beside System.Resources.Extensions, which reads its form's resources, redirecting the version they name to its own",
      async () => {
        const work = await scratch();
        const result = await roundTrip("net48-winforms", xray, {
          workDirectory: work,
        });
        expect(result.passed, formatRoundTrip(result)).toBe(true);
        const [rebuilt] = (
          await readdir(join(work, "rebuilt", "bin"), {
            withFileTypes: true,
            recursive: true,
          })
        )
          .filter((entry) => entry.isFile() && entry.name === "Stopwatch.exe")
          .map((entry) => entry.parentPath);

        expect(
          existsSync(
            join(rebuilt as string, "System.Resources.Extensions.dll"),
          ),
        ).toBe(true);
        expect(
          await readFile(
            join(rebuilt as string, "Stopwatch.exe.config"),
            "utf8",
          ),
        ).toMatch(
          /<assemblyIdentity name="System\.Resources\.Extensions"[^>]*\/>\s*<bindingRedirect oldVersion="0\.0\.0\.0-8\.0\.0\.0" newVersion="8\.0\.0\.0" \/>/,
        );
      },
      ROUND_TRIP_TIMEOUT_MS,
    );
  });
});
