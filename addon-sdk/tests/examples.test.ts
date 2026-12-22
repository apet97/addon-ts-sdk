import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { canPerform } from "@apet97/clockify115-sdk/capabilities";
import { expect, it } from "vitest";
import { uses } from "../../create-clockify-addon/src/spec-rules.mjs";

type Operation = Parameters<typeof canPerform>[0];
const examples = resolve(import.meta.dirname, "../../examples");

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

it("the lowest plan of each example has every operation that the example uses", () => {
  const missing = readdirSync(examples)
    .filter((name) => existsSync(join(examples, name, "addon.spec.json")))
    .flatMap((name) => {
      const read = (file: string) =>
        JSON.parse(readFileSync(join(examples, name, file), "utf8")) as Record<string, unknown>;
      const plan = read("manifest.json").minimalSubscriptionPlan as string;
      return [...new Set(uses(read("addon.spec.json")) as Operation[])]
        .filter(
          (operation) =>
            canPerform(operation, { plan, tokenType: "addonToken" }).reason ===
            "plan_feature_unavailable",
        )
        .map((operation) => `${name}: ${operation} on ${plan}`);
    });
  expect(missing).toEqual([]);
});
