import { configDefaults, defineConfig } from "vitest/config";

const workerd = "tests/**/*.workerd.test.ts";
const built = "tests/**/*.built.test.ts";

export default defineConfig({
  test: {
    environment: "node",
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          include: ["tests/**/*.test.ts"],
          exclude: [...configDefaults.exclude, workerd, built],
        },
      },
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
