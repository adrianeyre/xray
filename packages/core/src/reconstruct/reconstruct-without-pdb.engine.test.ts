// These run the real engine, built by the global setup (../engine/build-engine.ts),
// and the real `dotnet build`, on the real Fixtures: the Round-trip of each Fixture without its PDB, and the C# decompiled.
// reconstruct-engine.testing.ts holds what these files share.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildFixture, formatRoundTrip, roundTrip } from "@xray/fixtures";
import { afterEach, describe, expect, it } from "vitest";

import { reconstruct } from "./reconstruct.js";
import {
  ROUND_TRIP_TIMEOUT_MS,
  removeScratch,
  scratch,
  withoutPdb,
  xrayWithoutPdb,
  ladder,
} from "./reconstruct-engine.testing.js";

afterEach(removeScratch);

describe("reconstruct (against the real engine): the Round-trip of each Fixture without its PDB, and the C# decompiled", () => {
  it.each(ladder)(
    "makes a Full Reconstruction of the %s Fixture without its PDB, which passes the Round-trip",
    async (fixture) => {
      const result = await roundTrip(fixture, xrayWithoutPdb);

      expect(result.passed, formatRoundTrip(result)).toBe(true);
      expect(result.runs.length).toBeGreaterThan(0);
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  // The compiler turns lambdas into closure classes and async methods and
  // iterators into state machines; each must come back as the C# it was,
  // even with no PDB to say what its locals were called.
  it.each([
    [
      "closures-linq",
      [
        "Func<int, int> result = (int value) => value + amount;",
        "var obj = (int value, int by = 3) => value * by;",
        "from word in words",
        "join team in Teams on person.Team equals team.Name into teams",
        // A query the continuation follows is parenthesized, or it takes the
        // continuation as its own (CS1931).
        "select Part(t)) into g",
        "select n + 1) into g",
        "yield return start + i;",
        "yield break;",
        "IEnumerable<int> Range()",
        "Expression<Func<int, int, int>> expression = (int a, int b) => a * b + (a - b) % 3;",
      ],
    ],
    [
      "async-await",
      [
        "private static async Task<int> Main(string[] args)",
        "public static async ValueTask<int> SquareAsync(int value)",
        "Func<int, Task<int>> addLater = async (int value) =>",
        "async Task<string> DescribeAsync(int value)",
        "await context.Later().ConfigureAwait(continueOnCapturedContext: false);",
        "public static async IAsyncEnumerable<int> EvensAsync(int[] values, List<string> log, [EnumeratorCancellation] CancellationToken token = default(CancellationToken))",
        "await foreach (int item5 in TicksAsync(context, 2).ConfigureAwait(continueOnCapturedContext: false))",
        "await using Resource first = new Resource(name, log);",
      ],
    ],
  ])(
    "decompiles the %s Fixture's closures, iterators and async methods back to C#, not the classes the compiler made of them, without its PDB",
    async (fixture, expected) => {
      const { assemblyPath } = await buildFixture(fixture);
      const output = join(await scratch(), "out");

      const reconstruction = await reconstruct(
        await withoutPdb(assemblyPath),
        output,
        { build: false },
      );

      if (!reconstruction.accepted) {
        throw new Error(reconstruction.classification.explanation);
      }
      const sources = reconstruction.solution.files.filter((file) =>
        file.endsWith(".cs"),
      );
      const code = (
        await Promise.all(
          sources.map((file) => readFile(join(output, file), "utf8")),
        )
      ).join("\n");
      for (const line of expected) {
        expect(code).toContain(line);
      }
      // No state machine, closure class or anything else the compiler names
      // <…>, which would be declared escaped, as _003C…
      expect(code).not.toMatch(
        /IAsyncStateMachine|StateMachine\(|MoveNext\(\)|<>1__state|_003C|DisplayClass/,
      );
      expect(sources.some((file) => /AnonymousDelegate|_003C/.test(file))).toBe(
        false,
      );
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  // Records, primary constructors and file-scoped types must come back as
  // such, compiled as C# 12, the language they need; a copy, a throw
  // expression and an unmatched switch expression must come back as C# can
  // write them, not as the compiler's members and helpers; even with no PDB
  // to say what its locals were called, or which file each type was in.
  it.each([
    [
      "records-patterns",
      [
        "public record struct Point(int X, int Y)",
        "public readonly record struct Money(decimal Amount, string Currency)",
        "public abstract record Person(string Name)",
        "public sealed record Manager(string Name, int Level, int Reports) : Employee(Name, Level);",
        "public string Host\n\t{\n\t\tget\n\t\t{\n\t\t\treturn host;\n\t\t}\n\t\tinit",
        'employee with\n\t\t{\n\t\t\tTags = new string[1] { "remote" }\n\t\t};',
        "employee2 == employee2 with { }",
        "public override int GetHashCode()\n\t{\n\t\treturn 0;\n\t}",
        "throw new SwitchExpressionException(suit);",
      ],
      [],
    ],
    [
      "newer-features",
      [
        "public class Counter(string name, int start = 1)",
        "public sealed class Labelled(string label, int start, int end) : Interval(start, end)",
        "public struct Tally(int count)",
        "public sealed class Temperature(double celsius)",
        'private readonly double kelvin = ((celsius < -273.15) ? throw new ArgumentOutOfRangeException("celsius", $"{celsius} C is below absolute zero.") : (celsius + 273.15));',
        "file static class Format",
        "file sealed class Shouter : IShout",
        'return Format.Apply("hello, " + new Shouter().Shout(name));',
      ],
      // Each file-scoped type in the file it was declared in, as its name records.
      ["NewerFeatures/Files/Greetings.cs", "NewerFeatures/Files/Farewells.cs"],
    ],
  ])(
    "decompiles the %s Fixture's records, primary constructors and file-scoped types back to C# 12, without its PDB",
    async (fixture, expected, files) => {
      const { assemblyPath } = await buildFixture(fixture);
      const output = join(await scratch(), "out");

      const reconstruction = await reconstruct(
        await withoutPdb(assemblyPath),
        output,
        { build: false },
      );

      if (!reconstruction.accepted) {
        throw new Error(reconstruction.classification.explanation);
      }
      const project = await readFile(
        join(output, reconstruction.solution.projectPath),
        "utf8",
      );
      expect(project).toContain("<LangVersion>12.0</LangVersion>");
      const sources = reconstruction.solution.files.filter((file) =>
        file.endsWith(".cs"),
      );
      expect(sources).toEqual(expect.arrayContaining(files));
      const code = (
        await Promise.all(
          sources.map((file) => readFile(join(output, file), "utf8")),
        )
      ).join("\n");
      for (const line of expected) {
        expect(code).toContain(line);
      }
      // No member, helper or name of the compiler's that C# cannot write.
      expect(code).not.toMatch(
        /PrivateImplementationDetails|_003CClone|_002Ector|\.ctor|_003C\w+_003EF[0-9A-F]{64}__|_003C\w+_003EP\b/,
      );
    },
    ROUND_TRIP_TIMEOUT_MS,
  );

  // The regex source generator implements each [GeneratedRegex] method as the
  // Fixture is built, and again as its Recovered Solution is: each must come
  // back as the partial declaration it was, without what the generator wrote
  // of it, which it refuses (SYSLIB1043), with its PDB and without.
});
