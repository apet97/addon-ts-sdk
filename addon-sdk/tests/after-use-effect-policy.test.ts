import { ESLint } from "eslint";
import { globSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateFromSpec } from "../../create-clockify-addon/src/index.mjs";

const root = resolve(import.meta.dirname, "../..");
const rule = "repo/no-after-use-effect";
const lint = new ESLint({
  cwd: root,
  overrideConfig: {
    files: ["**/tests/policy-probe.{ts,tsx}"],
    languageOptions: {
      parserOptions: {
        project: false,
        projectService: {
          allowDefaultProject: ["tests/policy-probe.tsx", "tests/policy-probe.ts"],
        },
      },
    },
  },
});
const typescript = join(root, "addon-sdk/tests/policy-probe.ts");
const probe = typescript + "x";

const projectTimeout = 300_000;

describe("type-aware lint rules", { timeout: projectTimeout }, () => {
  it("reports missing switch cases and impossible conditions", async () => {
    const [result] = await lint.lintText(
      `export function choose(value: "one" | "two") {
        if (value === undefined) return 0;
        switch (value) { case "one": return 1; }
      }`,
      { filePath: typescript },
    );
    expect(result.fatalErrorCount).toBe(0);
    expect(result.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: "@typescript-eslint/switch-exhaustiveness-check",
          severity: 2,
        }),
        expect.objectContaining({
          ruleId: "@typescript-eslint/no-unnecessary-condition",
          severity: 2,
        }),
      ]),
    );
  });
});

it.each(["create-clockify-addon/src/index.mjs", "scripts/verify-docs.mjs"])(
  "reports a name in %s that no import and no global of Node gives",
  { timeout: projectTimeout },
  async (file) => {
    const [result] = await lint.lintText("setTimeout(join, structuredClone(1), performance);\n", {
      filePath: join(root, file),
    });
    expect(result.messages).toEqual([
      expect.objectContaining({
        ruleId: "no-undef",
        severity: 2,
        message: "'join' is not defined.",
      }),
    ]);
  },
);

describe("afterUseEffect policy", { timeout: projectTimeout }, () => {
  it.each([
    "addon-sdk/src/index.ts",
    "create-clockify-addon/src/index.mjs",
    "scripts/verify-docs.mjs",
    "workers-compat/worker.js",
  ])("enables the error in %s", async (file) => {
    const config = await lint.calculateConfigForFile(join(root, file));
    expect(config?.rules?.[rule][0]).toBe(2);
  });

  it.each([
    "afterUseEffect()",
    "afteruseeffect()",
    "bridge.AFTERUSEEFFECT()",
    'bridge["AfterUseEffect"]()',
    "bridge[`afterUseEffect`]()",
    'bridge["AFTER" + "use" + "effect"]()',
    'const { "afterUseEffect": subscribe } = bridge',
    'const api = { "afterUseEffect"() {} }',
    "class Bridge { #afterUseEffect() {} }",
    'class Bridge { "afterUseEffect" = 1 }',
    'interface Bridge { "afterUseEffect": number }',
    'interface Bridge { "afterUseEffect"(): void }',
    'import { "afterUseEffect" as subscribe } from "bridge"',
    'export { subscribe as "afterUseEffect" } from "bridge"',
    'import "bridge/AFTERuseEffect/index.tsx"',
    'export * as "afterUseEffect" from "bridge"',
    'export * from "./afterUseEffect.js"',
    'export { default } from "afterUseEffect"',
    'require("./afterUseEffect.cjs")',
    'import("./after" + "UseEffect.mts")',
    'import subscribe = require("bridge/afterUseEffect/index")',
    "const element = <AfterUseEffect />",
  ])("rejects %s", async (code) => {
    const [result] = await lint.lintText(code, { filePath: probe });
    expect(result.messages).toContainEqual(expect.objectContaining({ ruleId: rule, severity: 2 }));
  });

  it("accepts ordinary strings and subscription APIs", async () => {
    const [result] = await lint.lintText(
      'import bridge from "bridge/afterUseEffectHelpers"; export const label = "afterUseEffect"; bridge.subscribe(label);',
      { filePath: probe },
    );
    expect(result.messages).toEqual([]);
  });

  it.each([
    ["node", "sqlite"],
    ["worker", "d1"],
  ] as const)("checks the generated %s %s TypeScript", async (runtime, store) => {
    const directory = await mkdtemp(join(tmpdir(), "addon-policy-"));
    const spec = {
      specVersion: 2,
      key: "policy",
      name: "Policy",
      runtime,
      store,
      components: { page: { type: "sidebar", views: { rows: {} } } },
      actions: { save: {} },
      webhooks: { invoices: { events: "NEW_INVOICE" } },
      lifecycle: { installed: {}, deleted: {} },
      jobs: { sync: { concurrency: "one-per-workspace", every: "hour" } },
    } as const;
    try {
      await generateFromSpec({ directory, spec });
      const files = globSync("**/*.{ts,tsx,mts,cts}", { cwd: directory });
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        const filePath = join(root, "addon-sdk", file);
        expect((await lint.calculateConfigForFile(filePath))?.rules?.[rule][0], file).toBe(2);
        const [result] = await lint.lintText(await readFile(join(directory, file), "utf8"), {
          filePath: file.endsWith(".tsx") ? probe : typescript,
        });
        expect(result.fatalErrorCount, file).toBe(0);
        expect(
          result.messages.filter((message) => message.ruleId === rule),
          file,
        ).toEqual([]);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
