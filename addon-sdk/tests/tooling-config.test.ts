import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ciSteps } from "./ci-steps.js";
import { older, packageNode, projectNode } from "../../create-clockify-addon/src/node-version.mjs";
import { workerNode } from "./node-needs";

describe("tooling configuration", () => {
  const packageRoot = process.cwd();
  const repoRoot = resolve(packageRoot, "..");

  it("wires the coverage gate and uses Vitest 4 coverage fields", () => {
    const packageJson = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));
    const rootPackageJson = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8"));
    const config = readFileSync(resolve(packageRoot, "vitest.config.mts"), "utf8");

    expect(packageJson.scripts["test:coverage"]).toBe(
      "vitest run --coverage --project node --project workerd",
    );
    expect(rootPackageJson.scripts["test:coverage"]).toBe(
      "npm run test:coverage -w @apet97/clockify-addon-sdk",
    );
    const ciVerifySteps = ciSteps("ci:verify");
    expect(ciVerifySteps).toContain("npm run test:coverage");
    expect(
      ciVerifySteps.slice(0, ciVerifySteps.indexOf("npm run test:coverage")),
      "Build the SDK before coverage. Without dist the creator loads the SDK source a second time through tsx, and V8 coverage mis-maps both copies.",
    ).toContain("npm run build");
    expect(packageJson.devDependencies["@vitest/coverage-v8"]).toMatch(/^\^4\./);
    expect(config).toContain('provider: "v8"');
    expect(config).toContain('reporter: ["text", "json-summary"]');
    expect(config).toContain('include: ["src/**/*.ts"]');
    expect(config).toContain('"src/clockify/generated/**"');
    expect(config).not.toContain("all:");
    expect(config).not.toContain("extensions:");
  });

  it("keeps Makefile aliases aligned with root npm gates", () => {
    const makefile = readFileSync(resolve(repoRoot, "Makefile"), "utf8");

    expect(makefile).toContain("verify-fast:");
    expect(makefile).toContain("\tnpm run verify:fast");
    expect(makefile).toContain("ci-verify:");
    expect(makefile).toContain("\tnpm run ci:verify");
    expect(makefile).toContain("package-lint:");
    expect(makefile).toContain("\tnpm run verify:package-lint");
    expect(makefile).toContain("addon-sdk-package: ci-verify");
    expect(makefile).toContain("addon-sdk-parity: verify-fast");
  });

  it("includes every root release tool in the canonical lint and format gates", () => {
    const rootPackageJson = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8"));
    const rootEslintConfigPath = resolve(repoRoot, "eslint.config.mjs");
    const ciVerifySteps = ciSteps("ci:verify");
    const marketplaceDocsIndex = ciVerifySteps.indexOf("npm run verify:marketplace-docs");

    expect(existsSync(rootEslintConfigPath)).toBe(true);
    const rootEslintConfig = readFileSync(rootEslintConfigPath, "utf8");
    expect(rootEslintConfig).toContain("./addon-sdk/eslint.config.mjs");
    expect(rootPackageJson.scripts["verify:docs"]).toBe("node scripts/verify-docs.mjs");
    expect(ciVerifySteps).toContain("npm run verify:docs");
    expect(marketplaceDocsIndex).toBeGreaterThanOrEqual(0);
    expect(ciVerifySteps[marketplaceDocsIndex + 1]).toBe("npm run verify:docs");
    for (const area of ["scripts", "create-clockify-addon", "workers-compat"]) {
      expect(rootPackageJson.scripts["lint:release-tools"]).toContain(area);
      expect(rootPackageJson.scripts["format:release-tools:check"]).toContain(area);
    }
    expect(rootPackageJson.scripts.lint).toBe(
      "npm run lint -w @apet97/clockify-addon-sdk && npm run lint:release-tools",
    );
    expect(rootPackageJson.scripts["format:check"]).toBe(
      "npm run format:check -w @apet97/clockify-addon-sdk && npm run format:release-tools:check",
    );
  });

  it("states the Node version for building an add-on in one sentence, everywhere", () => {
    const sentence =
      "You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later.";
    expect([projectNode, packageNode]).toEqual(["24.15.0", "22.13.0"]);
    for (const file of [
      "README.md",
      "AGENTS.md",
      "docs/getting-started.md",
      "docs/quick-start.md",
      "docs/maintainers/quality-gates.md",
      "addon-sdk/README.md",
      "addon-sdk/docs/dependency-strategy.md",
      "create-clockify-addon/README.md",
    ]) {
      const text = readFileSync(resolve(repoRoot, file), "utf8").replace(/\s+/g, " ");
      expect(text, file).toContain(sentence);
      // What remains can name the oldest version in CI, but no second requirement.
      const rest = text.replaceAll(sentence, "");
      expect(rest, file).not.toMatch(
        /24\.15|Node 22\.\d+(?:\.\d+)?\+? or (?:newer|later)|Node 22\.13\.0\+/,
      );
    }
  });

  it("names the Node version that the tests of a Worker project need", () => {
    // miniflare names it. Tests that need it skip on an older Node, so the jobs on Node 24 must be new enough.
    expect(workerNode).toMatch(/^\d+\.\d+\.\d+$/);
    expect(older(projectNode, workerNode)).toBe(false);
    const version = workerNode.replace(/\.\d+$/, "");
    const text = (file: string) => readFileSync(resolve(repoRoot, file), "utf8");
    expect(text("DECISIONS.md")).toContain(`need Node ${version} or later`);
    expect(text("AGENTS.md")).toContain(`a Node older than ${version}`);
  });

  it("checks indexed access in every generated project, example and platform solution", () => {
    const folders = [
      ...readdirSync(resolve(repoRoot, "examples")).map((name) => `examples/${name}`),
      ...readdirSync(resolve(repoRoot, "benchmark/solutions")).flatMap((task) => [
        `benchmark/solutions/${task}/platform`,
        `benchmark/solutions/${task}/wrong`,
      ]),
    ].filter((folder) => existsSync(resolve(repoRoot, folder, "tsconfig.json")));
    expect(folders.length).toBeGreaterThan(40);
    for (const folder of folders) {
      const { compilerOptions } = JSON.parse(
        readFileSync(resolve(repoRoot, folder, "tsconfig.json"), "utf8"),
      );
      expect(compilerOptions.noUncheckedIndexedAccess, folder).toBe(true);
    }
  });

  it("lists in the lock file what the package.json of each workspace names", () => {
    // npm ci accepts a lock file with more dependencies than package.json names.
    const { packages } = JSON.parse(readFileSync(resolve(repoRoot, "package-lock.json"), "utf8"));
    const named = (item: Record<string, Record<string, string>>) =>
      ["dependencies", "devDependencies", "peerDependencies"].map((kind) => item[kind] ?? {});
    const workspaces = Object.keys(packages).filter((path) => !path.includes("node_modules"));
    expect(workspaces).toEqual(expect.arrayContaining(["", "addon-sdk", "examples/time-ledger"]));
    for (const path of workspaces) {
      const manifest = readFileSync(resolve(repoRoot, path, "package.json"), "utf8");
      expect(named(packages[path]), path || "the root").toEqual(named(JSON.parse(manifest)));
    }
  });

  it("keeps source tooling on its tested Node and dependency lines", () => {
    const rootPackageJson = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8"));
    const sdkPackageJson = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));
    const creatorPackageJson = JSON.parse(
      readFileSync(resolve(repoRoot, "create-clockify-addon", "package.json"), "utf8"),
    );
    const workflow = readFileSync(resolve(repoRoot, ".github", "workflows", "ci.yml"), "utf8");
    const dependabot = readFileSync(resolve(repoRoot, ".github", "dependabot.yml"), "utf8");

    expect(rootPackageJson.engines?.node).toBe(">=22.13.0");
    expect(sdkPackageJson.engines.node).toBe(">=22.13.0");
    expect(creatorPackageJson.engines.node).toBe(">=22.13.0");
    expect(sdkPackageJson.devDependencies).toMatchObject({
      "@arethetypeswrong/cli": "^0.18.5",
      "@types/node": "^22.20.1",
      "@vitest/coverage-v8": "^4.1.11",
      eslint: "^10.8.1",
      prettier: "^3.9.6",
      tsx: "^4.23.12",
      typescript: "^6.0.3",
      "typescript-eslint": "^8.67.0",
      vite: "^8.2.2",
      vitest: "^4.1.10",
    });
    const minimum = rootPackageJson.engines.node.replace(">=", "").replaceAll(".", "\\.");
    expect(workflow).toMatch(new RegExp(`- node-version: ${minimum}\\s+script: ci:minimum`));
    expect(workflow).toMatch(/- node-version: 24\.x\s+script: ci:sdk/);
    expect(rootPackageJson.scripts["ci:minimum"]).toBe(
      "npm run type-check && npm run test:minimum",
    );
    expect(rootPackageJson.scripts["test:minimum"]).toBe(
      "npm run build && npm run test:minimum -w @apet97/clockify-addon-sdk",
    );
    expect(sdkPackageJson.scripts["test:minimum"]).toBe("vitest run --project node");
    expect(dependabot).toContain('        update-types:\n          - "minor"\n          - "patch"');
    expect(dependabot).toMatch(
      /dependency-name: "@types\/node"[\s\S]*?update-types:[\s\S]*?"version-update:semver-major"/,
    );
    expect(dependabot).toMatch(
      /dependency-name: "typescript"[\s\S]*?update-types:[\s\S]*?"version-update:semver-major"/,
    );
  });
});
