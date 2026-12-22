import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { canPerform } from "@apet97/clockify115-sdk/capabilities";
import { expect, it } from "vitest";
import { operationsOf } from "../../create-clockify-addon/src/compile.mjs";

type Operation = Parameters<typeof canPerform>[0];
const examples = resolve(import.meta.dirname, "../../examples");
const digests = join(import.meta.dirname, "fixtures/example-migrations.json");

/** The TypeScript files of the examples that run the add-on against a Clockify twin. */
const harnesses = readdirSync(examples).flatMap((example) =>
  ["src", "tests"].flatMap((folder) => {
    let names: string[];
    try {
      names = readdirSync(join(examples, example, folder), { recursive: true }) as string[];
    } catch {
      return [];
    }
    return names
      .filter((name) => name.endsWith(".ts") && join(folder, name) !== join("src", "index.ts"))
      .map((name) => join(example, folder, name))
      .filter((name) =>
        readFileSync(join(examples, name), "utf8").match(/\bawait serve\(|\.instantiate\(/),
      );
  }),
);

it("each harness of the examples reports the requests that the twin refuses", () => {
  expect(harnesses.length).toBeGreaterThan(20);
  expect(
    harnesses.filter(
      (name) => !readFileSync(join(examples, name), "utf8").includes("refusalLog().watch("),
    ),
  ).toEqual([]);
});

it("no example changes a migration: a database that ran it never runs it again", () => {
  const texts = readdirSync(examples)
    .map((name) => [name, join(examples, name, "addon.spec.json")] as const)
    .filter(([, spec]) => existsSync(spec))
    .map(([name, spec]) => {
      const { migrations = [] } = JSON.parse(readFileSync(spec, "utf8")) as {
        migrations?: readonly { version: number; statements: readonly string[] }[];
      };
      return [
        name,
        Object.fromEntries(
          migrations.map(({ version, statements }) => [
            version,
            createHash("sha256").update(JSON.stringify(statements)).digest("hex").slice(0, 16),
          ]),
        ),
      ] as const;
    })
    .filter(([, versions]) => Object.keys(versions).length);
  expect(
    Object.fromEntries(texts),
    "A new migration: add its digest to tests/fixtures/example-migrations.json. A changed one: when a published version of the example has it, put its text back and give the change a new version.",
  ).toEqual(JSON.parse(readFileSync(digests, "utf8")));
});

it("the lowest plan of each example has every operation that the example uses", () => {
  const missing = readdirSync(examples)
    .filter((name) => existsSync(join(examples, name, "addon.spec.json")))
    .flatMap((name) => {
      const read = (file: string) =>
        JSON.parse(readFileSync(join(examples, name, file), "utf8")) as Record<string, unknown>;
      const plan = read("manifest.json").minimalSubscriptionPlan as string;
      const operations: Set<Operation> = operationsOf(
        read("addon.spec.json"),
        join(examples, name),
      );
      return [...operations]
        .filter(
          (operation) =>
            canPerform(operation, { plan, tokenType: "addonToken" }).reason ===
            "plan_feature_unavailable",
        )
        .map((operation) => `${name}: ${operation} on ${plan}`);
    });
  expect(missing).toEqual([]);
});
