import { readdirSync, readFileSync } from "node:fs";
import { configDefaults, defineConfig } from "vitest/config";
import { ByTime } from "./tests/by-time.mjs";

const workerd = "tests/**/*.workerd.test.ts";
const built = "tests/**/*.built.test.ts";
const tests = new URL("tests/", import.meta.url);
/** The projects of the CI jobs that divide their files. */
const divided = { testTimeout: 300_000, setupFiles: ["./tests/cpu-time.setup.ts"] };

// A test that runs the creator type-checks whole projects. These tests take most of the suite's time, so CI runs
// them in jobs of their own. The content of a test file and of the helpers beside it that it imports decides, so a new
// file needs no entry here.
const usesCreator = /["'`/]create-clockify-addon(?:["'`]|\/(?:src|bin)\b)/;
const sources = new Map(
  readdirSync(tests)
    .filter((name) => /^[^.]+(?:\.test)?\.ts$/.test(name))
    .map((name) => [name, readFileSync(new URL(name, tests), "utf8")]),
);
const runsCreator = new Set(
  [...sources].filter(([, source]) => usesCreator.test(source)).map(([name]) => name),
);
// The loop also visits what it adds: a helper can import another one.
for (const helper of runsCreator)
  for (const [name, source] of sources)
    if (source.includes(`from "./${helper.slice(0, -".ts".length)}"`)) runsCreator.add(name);
const creator = [...runsCreator]
  .filter((name) => name.endsWith(".test.ts"))
  .map((name) => `tests/${name}`);

export default defineConfig({
  test: {
    environment: "node",
    sequence: { sequencer: ByTime },
    // Most tests here wait for a process or for a timer. VITEST_MAX_WORKERS leaves cores to something else.
    maxWorkers: "100%",
    // A busy machine slows a test several times over. The limits only have to catch a hang.
    testTimeout: 30_000,
    expect: { poll: { timeout: 10_000 } },
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          include: ["tests/**/*.test.ts"],
          exclude: [...configDefaults.exclude, workerd, built, ...creator],
        },
      },
      // These tests run the creator, tsc and whole add-ons.
      { extends: true, test: { name: "creator", include: creator, ...divided } },
      { extends: true, test: { name: "workerd", include: [workerd] } },
      { extends: true, test: { name: "built", include: [built], ...divided } },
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
