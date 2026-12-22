import { readdirSync, readFileSync } from "node:fs";
import { configDefaults, defineConfig } from "vitest/config";
import { ByTime } from "./tests/by-time.mjs";

const workerd = "tests/**/*.workerd.test.ts";
const built = "tests/**/*.built.test.ts";
const tests = new URL("tests/", import.meta.url);

// A test that runs the creator type-checks whole projects. These tests take most of the suite's time, so CI runs
// them in jobs of their own. The content of a test file decides, so a new file needs no entry here.
const usesCreator = /["'`/]create-clockify-addon(?:["'`]|\/(?:src|bin)\b)/;
const creator = readdirSync(tests)
  .filter((name) => /^[^.]+\.test\.ts$/.test(name))
  .filter((name) => usesCreator.test(readFileSync(new URL(name, tests), "utf8")))
  .map((name) => `tests/${name}`);

export default defineConfig({
  test: {
    environment: "node",
    sequence: { sequencer: ByTime },
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          include: ["tests/**/*.test.ts"],
          exclude: [...configDefaults.exclude, workerd, built, ...creator],
        },
      },
      { extends: true, test: { name: "creator", include: creator } },
      { extends: true, test: { name: "workerd", include: [workerd] } },
      { extends: true, test: { name: "built", include: [built] } },
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["src/**/*.ts"],
      exclude: ["src/clockify/generated/**", "src/**/*.d.ts", "src/testing/**"],
      thresholds: {
        statements: 97,
        branches: 92,
        functions: 98,
        lines: 98,
      },
    },
    typecheck: {
      checker: "tsc",
    },
  },
});
