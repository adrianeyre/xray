// These run the real engine, built by the global setup (../engine/build-engine.ts),
// and the real `dotnet build`, on the real Fixtures: WPF, and the inputs it refuses.
// reconstruct-engine.testing.ts holds what these files share.

import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildFixture,
  formatRoundTrip,
  NATIVE_EXECUTABLE_FIXTURE,
  roundTrip,
} from "@xray/fixtures";
import { afterEach, describe, expect, it } from "vitest";

import { startEngine } from "../engine/engine-client.js";
import { inspectAssembly } from "../inspect/inspect-assembly.js";
import { defaultGlobalPackagesFolder } from "./package-sources.js";
import { reconstruct } from "./reconstruct.js";
import {
  ROUND_TRIP_TIMEOUT_MS,
  removeScratch,
  scratch,
  xray,
  xrayWithoutPdb,
} from "./reconstruct-engine.testing.js";

afterEach(removeScratch);

describe("reconstruct (against the real engine): WPF, and the inputs it refuses", () => {
  describe("the WPF Fixtures", () => {
    const fixtures = [
      {
        fixture: "wpf",
        name: "Tally",
        assembly: "Tally.dll",
        documents: [
          { entry: "themes/palette.baml", class: null },
          {
            entry: "controls/countbadge.baml",
            class: "Tally.Controls.CountBadge",
          },
          { entry: "mainwindow.baml", class: "Tally.MainWindow" },
          {
            entry: "app.baml",
            class: "Tally.App",
            applicationDefinition: true,
          },
        ],
        resources: ["assets/tally.png"],
      },
      {
        fixture: "net48-wpf",
        name: "Swatches",
        assembly: "Swatches.exe",
        documents: [
          { entry: "themes/styles.baml", class: null },
          { entry: "previewwindow.baml", class: "Swatches.PreviewWindow" },
          { entry: "mainwindow.baml", class: "Swatches.MainWindow" },
          {
            entry: "app.baml",
            class: "Swatches.App",
            applicationDefinition: true,
          },
          {
            entry: "controls/swatchchip.baml",
            class: "Swatches.Controls.SwatchChip",
          },
        ],
        resources: ["assets/swatches.png"],
      },
    ] as const;

    /**
     * Where WPF's reference assemblies are, which the engine needs to tell the
     * types BAML names: none on Windows, which has them; elsewhere, the
     * targeting pack of the Fixture's framework, which building it restored
     * into the global-packages folder: the Windows Desktop framework's for
     * `wpf`, .NET Framework 4.8's for `net48-wpf`.
     */
    async function wpfReferences(fixture: string): Promise<string[]> {
      if (process.platform === "win32") {
        return [];
      }
      if (fixture === "net48-wpf") {
        return [
          join(
            defaultGlobalPackagesFolder(),
            "microsoft.netframework.referenceassemblies.net48",
            "1.0.3",
            "build",
            ".NETFramework",
            "v4.8",
          ),
        ];
      }
      const packs = join(
        defaultGlobalPackagesFolder(),
        "microsoft.windowsdesktop.app.ref",
      );
      const latest = (await readdir(packs))
        .filter((version) => version.startsWith("8.0."))
        .sort((a, b) => Number(a.split(".")[2]) - Number(b.split(".")[2]))
        .at(-1);
      return [join(packs, latest as string, "ref", "net8.0")];
    }

    /**
     * The XAML the engine decompiles an Assembly's BAML to, by entry, and
     * every other entry of its WPF resources, by name, as base64.
     */
    async function wpfResourcesOf(
      fixture: string,
      name: string,
      path: string,
    ): Promise<{
      xaml: unknown;
      others: Record<string, unknown>;
    }> {
      const engine = await startEngine();
      try {
        const { xaml } = await engine.request("decompile", {
          path,
          languageVersion: "12.0",
          referenceDirectories: await wpfReferences(fixture),
        });
        const { resources } = (await engine.request("resources", {
          path,
        })) as {
          resources: {
            name: string;
            entries: { name: string; value: string }[];
          }[];
        };
        const entries =
          resources.find((resource) => resource.name === `${name}.g.resources`)
            ?.entries ?? [];
        return {
          xaml,
          others: Object.fromEntries(
            entries
              .filter((entry) => !entry.name.endsWith(".baml"))
              .map((entry) => [entry.name, entry.value]),
          ),
        };
      } finally {
        await engine.stop();
      }
    }

    it.each(
      fixtures.flatMap(({ fixture }) => [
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
      "rebuilds the $fixture Fixture's $name with its WPF resources as they were: each BAML document, its resource dictionary and styles among them, decompiling to the same XAML as the original's, and its Resource files byte for byte",
      async ({ fixture, name, assembly, documents, resources }) => {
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

        const wpf = await wpfResourcesOf(fixture, name, original.assemblyPath);
        expect(wpf).toMatchObject({
          xaml: {
            resource: `${name}.g.resources`,
            notDecompiled: null,
            documents,
          },
          others: Object.fromEntries(
            resources.map((resource) => [
              resource,
              expect.any(String) as unknown,
            ]),
          ),
        });
        expect(Object.keys(wpf.others)).toEqual(resources);
        expect(await wpfResourcesOf(fixture, name, rebuilt as string)).toEqual(
          wpf,
        );
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it(
      "recovers the wpf Fixture's resource dictionary and styles as its XAML had them, each XAML file beside a code-behind that leaves out what the markup compiler generates again, so it compiles without duplicate members",
      async () => {
        const { assemblyPath } = await buildFixture("wpf");
        const output = join(await scratch(), "out");

        const reconstruction = await reconstruct(assemblyPath, output);

        expect(reconstruction).toMatchObject({
          accepted: true,
          outcome: "full",
          summary: { outputKind: "wpf" },
          solution: {
            targetFramework: "net8.0-windows7.0",
            outputType: "WinExe",
          },
          build: { succeeded: true },
        });
        if (!reconstruction.accepted) {
          return;
        }
        expect(
          reconstruction.build?.diagnostics.filter(
            ({ severity }) => severity === "error",
          ),
        ).toEqual([]);
        // Duplicate members and definitions, and a second entry point.
        expect(reconstruction.build?.output).not.toMatch(
          /CS0102|CS0111|CS0101|CS0017/,
        );
        expect(reconstruction.solution.files).toEqual(
          expect.arrayContaining([
            "Tally/App.xaml",
            "Tally/App.xaml.cs",
            "Tally/MainWindow.xaml",
            "Tally/MainWindow.xaml.cs",
            "Tally/Controls/CountBadge.xaml",
            "Tally/Controls/CountBadge.xaml.cs",
            "Tally/Themes/Palette.xaml",
            "Tally/Assets/tally.png",
          ]),
        );
        const read = (...path: string[]) =>
          readFile(join(output, "Tally", ...path), "utf8");
        const palette = await read("Themes", "Palette.xaml");
        expect(palette).toMatch(/^<ResourceDictionary /);
        expect(palette).toContain(
          '<SolidColorBrush x:Key="AccentBrush" Color="{StaticResource Accent}" />',
        );
        expect(palette).toContain(
          '<sys:Double x:Key="BadgeFontSize">28</sys:Double>',
        );
        expect(palette).toContain(
          '<Style x:Key="Heading" TargetType="{x:Type TextBlock}">',
        );
        const app = await read("App.xaml");
        expect(app).toContain(
          '<ResourceDictionary Source="Themes/Palette.xaml" />',
        );
        // Its implicit style, keyed by the type it styles.
        expect(app).toContain(
          '<Style x:Key="{x:Type Button}" TargetType="{x:Type Button}">',
        );
        expect(app).toContain('StartupUri="MainWindow.xaml"');
        expect(app).toContain('Startup="App_Startup"');
        const window = await read("MainWindow.xaml");
        expect(window).toContain(
          '<Style x:Key="StepButton" TargetType="{x:Type Button}" BasedOn="{StaticResource {x:Type Button}}">',
        );
        expect(window).toContain(
          '<EventSetter Event="MouseDoubleClick" Handler="StepButton_MouseDoubleClick" />',
        );
        expect(window).toContain('Click="IncrementButton_Click"');
        expect(window).toContain('Loaded="Window_Loaded"');
        expect(await read("Controls", "CountBadge.xaml")).toContain(
          'x:FieldModifier="public"',
        );
        const codeBehind = await read("MainWindow.xaml.cs");
        expect(codeBehind).toContain(
          "public partial class MainWindow : Window\n",
        );
        expect(codeBehind).not.toMatch(
          /void InitializeComponent\(|Connect\(|_contentLoaded|_CreateDelegate|IComponentConnector/,
        );
        const project = await read("Tally.csproj");
        expect(project).toContain("<UseWPF>true</UseWPF>");
        expect(project).toContain(
          '<ApplicationDefinition Include="App.xaml" />',
        );
        expect(project).toContain('<Page Include="Themes\\Palette.xaml" />');
        expect(project).toContain('<Resource Include="Assets\\tally.png" />');
        expect(reconstruction.solution.projects[0]?.resources).toEqual([
          {
            name: "Tally.g.resources",
            culture: null,
            public: true,
            recoveredAs: "xaml",
            path: null,
            reason: null,
          },
        ]);
        expect(reconstruction.warnings).toEqual([]);
      },
      ROUND_TRIP_TIMEOUT_MS,
    );

    it(
      "recovers the net48-wpf Fixture's bindings, the converter its app declares, its DataTemplate, triggers and ControlTemplate as its XAML had them, its two windows and its UserControl each beside a code-behind, in a project for net48 built against the framework's reference assemblies",
      async () => {
        const { assemblyPath } = await buildFixture("net48-wpf");
        const output = join(await scratch(), "out");

        const reconstruction = await reconstruct(assemblyPath, output);

        expect(reconstruction).toMatchObject({
          accepted: true,
          outcome: "full",
          summary: { outputKind: "wpf" },
          solution: { targetFramework: "net48", outputType: "WinExe" },
          build: { succeeded: true },
        });
        if (!reconstruction.accepted) {
          return;
        }
        // Duplicate members and definitions, and a second entry point.
        expect(reconstruction.build?.output).not.toMatch(
          /CS0102|CS0111|CS0101|CS0017/,
        );
        expect(reconstruction.solution.files).toEqual(
          expect.arrayContaining([
            "Swatches/App.xaml",
            "Swatches/App.xaml.cs",
            "Swatches/MainWindow.xaml",
            "Swatches/MainWindow.xaml.cs",
            "Swatches/PreviewWindow.xaml",
            "Swatches/PreviewWindow.xaml.cs",
            "Swatches/Controls/SwatchChip.xaml",
            "Swatches/Controls/SwatchChip.xaml.cs",
            "Swatches/Themes/Styles.xaml",
            "Swatches/Assets/swatches.png",
            "Swatches/MixerViewModel.cs",
            "Swatches/ColorToBrushConverter.cs",
          ]),
        );
        const read = (...path: string[]) =>
          readFile(join(output, "Swatches", ...path), "utf8");
        const app = await read("App.xaml");
        expect(app).toContain('xmlns:local="clr-namespace:Swatches"');
        expect(app).toContain(
          '<local:ColorToBrushConverter x:Key="ColorToBrush" />',
        );
        expect(app).toContain(
          '<ResourceDictionary Source="Themes/Styles.xaml" />',
        );
        const window = await read("MainWindow.xaml");
        for (const binding of [
          "<local:MixerViewModel />",
          'Title="{Binding Hex, StringFormat=Swatches {0}}"',
          'Icon="pack://application:,,,/Assets/swatches.png"',
          'Value="{Binding Red}"',
          'Text="{Binding Value, ElementName=redSlider, StringFormat=N0}"',
          'Background="{Binding Color, Converter={StaticResource ColorToBrush}}"',
          'Text="{Binding Name, UpdateSourceTrigger=PropertyChanged}"',
          'Command="{Binding SaveCommand}"',
          'ItemsSource="{Binding Saved}"',
          '<DataTemplate DataType="{x:Type local:Swatch}">',
          '<controls:SwatchChip Color="{Binding Color}" />',
          'Loaded="Window_Loaded"',
        ]) {
          expect(window).toContain(binding);
        }
        expect(await read("Controls", "SwatchChip.xaml")).toContain(
          'Background="{Binding Color, Converter={StaticResource ColorToBrush}, RelativeSource={RelativeSource AncestorType=UserControl}}"',
        );
        expect(await read("PreviewWindow.xaml")).toContain(
          'WindowStyle="ToolWindow"',
        );
        const styles = await read("Themes", "Styles.xaml");
        expect(styles).toContain(
          '<Style x:Key="{x:Type Slider}" TargetType="{x:Type Slider}">',
        );
        expect(styles).toContain(
          '<Style x:Key="HexText" TargetType="{x:Type TextBlock}" BasedOn="{StaticResource Caption}">',
        );
        expect(styles).toContain(
          '<DataTrigger Value="True" Binding="{Binding IsDark}">',
        );
        expect(styles).toContain(
          '<ControlTemplate TargetType="{x:Type Button}">',
        );
        expect(styles).toContain(
          'Background="{TemplateBinding Control.Background}"',
        );
        expect(styles).toContain(
          '<Setter TargetName="chrome" Property="UIElement.Opacity" Value="0.85" />',
        );
        for (const codeBehind of [
          ["MainWindow.xaml.cs"],
          ["PreviewWindow.xaml.cs"],
          ["Controls", "SwatchChip.xaml.cs"],
        ]) {
          expect(await read(...codeBehind)).not.toMatch(
            /void InitializeComponent\(|Connect\(|_contentLoaded|_CreateDelegate|IComponentConnector/,
          );
        }
        expect(await read("Properties", "AssemblyInfo.cs")).toContain(
          "[assembly: ThemeInfo(ResourceDictionaryLocation.None, ResourceDictionaryLocation.SourceAssembly)]",
        );
        const project = await read("Swatches.csproj");
        expect(project).toContain("<TargetFramework>net48</TargetFramework>");
        expect(project).toContain("<UseWPF>true</UseWPF>");
        expect(project).not.toContain("EnableWindowsTargeting");
        expect(project).toContain(
          '<PackageReference Include="Microsoft.NETFramework.ReferenceAssemblies" Version="1.0.3" PrivateAssets="all" />',
        );
        expect(project).toContain(
          '<ApplicationDefinition Include="App.xaml" />',
        );
        expect(project).toContain('<Page Include="PreviewWindow.xaml" />');
        expect(project).toContain(
          '<Resource Include="Assets\\swatches.png" />',
        );
        expect(reconstruction.solution.projects[0]?.resources).toEqual([
          {
            name: "Swatches.g.resources",
            culture: null,
            public: true,
            recoveredAs: "xaml",
            path: null,
            reason: null,
          },
        ]);
        expect(reconstruction.warnings).toEqual([]);
      },
      ROUND_TRIP_TIMEOUT_MS,
    );
  });

  it("does not accept the native Fixture, and writes nothing", async () => {
    const output = join(await scratch(), "out");
    const inspected: unknown[] = [];

    const reconstruction = await reconstruct(
      NATIVE_EXECUTABLE_FIXTURE,
      output,
      {
        onInspected: (summary) => inspected.push(summary),
      },
    );

    expect(reconstruction).toMatchObject({
      accepted: false,
      classification: { kind: "native-executable" },
    });
    expect(existsSync(output)).toBe(false);
    // It has no metadata to summarize.
    expect(inspected).toEqual([]);
  });

  it(
    "tells of the arithmetic Fixture's metadata summary, as xray inspect gives it, as soon as analyse has read it",
    async () => {
      const { assemblyPath } = await buildFixture("arithmetic");
      const events: string[] = [];
      const inspected: unknown[] = [];

      await reconstruct(assemblyPath, join(await scratch(), "out"), {
        build: false,
        // On a slow machine analyse may also report its progress, once a
        // second.
        onProgress: (event) => {
          if (event.kind !== "stage-progress") {
            events.push(`${event.kind} ${event.stage}`);
          }
        },
        onInspected: (summary) => {
          inspected.push(summary);
          events.push("inspected");
        },
      });

      const inspection = await inspectAssembly(assemblyPath);
      expect(inspection.accepted).toBe(true);
      expect(inspected).toEqual([
        inspection.accepted ? inspection.summary : undefined,
      ]);
      expect(events.slice(0, 3)).toEqual([
        "stage-started analyse",
        "inspected",
        "stage-finished analyse",
      ]);
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  it(
    "refuses an output directory that is not empty, and replaces it when forced",
    async () => {
      const { assemblyPath } = await buildFixture("arithmetic");
      const output = await scratch();
      await writeFile(join(output, "notes.txt"), "mine");

      await expect(reconstruct(assemblyPath, output)).rejects.toMatchObject({
        code: "output-not-empty",
      });
      expect(await readdir(output)).toEqual(["notes.txt"]);

      await expect(
        reconstruct(assemblyPath, output, { force: true }),
      ).resolves.toMatchObject({ outcome: "full" });
      expect((await readdir(output)).sort()).toEqual([
        "Arithmetic",
        "Arithmetic.sln",
        "xray-report.json",
      ]);
    },
    ROUND_TRIP_TIMEOUT_MS,
  );
});
