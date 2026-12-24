import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { ciSteps } from "./ci-steps.js";
import { older, packageNode, projectNode } from "../../create-clockify-addon/src/node-version.mjs";
import { workerNode } from "./node-needs";

describe("tooling configuration", () => {
  const packageRoot = process.cwd();
  const repoRoot = resolve(packageRoot, "..");

  it("wires the coverage gate and keeps Vitest and its coverage package on one version", () => {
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
    // The coverage package accepts only the Vitest of its own version.
    expect(packageJson.devDependencies["@vitest/coverage-v8"]).toBe(
      packageJson.devDependencies.vitest,
    );
    expect(config).toContain('provider: "v8"');
    expect(config).toContain('reporter: ["text", "json-summary"]');
    expect(config).toContain('include: ["src/**/*.ts"]');
    expect(config).toContain('"src/clockify/generated/**"');
    expect(config).not.toContain("all:");
    expect(config).not.toContain("extensions:");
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

  it("checks indexed access in every example", () => {
    const folders = readdirSync(resolve(repoRoot, "examples"))
      .map((name) => `examples/${name}`)
      .filter((folder) => existsSync(resolve(repoRoot, folder, "tsconfig.json")));
    expect(folders.length).toBeGreaterThan(10);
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

  it("groups updates by packages that exist, and Vitest with its coverage package", () => {
    interface Update {
      "package-ecosystem": string;
      directory: string;
      groups?: Record<string, { patterns: string[]; "update-types"?: string[] }>;
    }
    const { updates } = parse(
      readFileSync(resolve(repoRoot, ".github", "dependabot.yml"), "utf8"),
    ) as { updates: Update[] };
    const { workspaces } = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")) as {
      workspaces: string[];
    };
    const folders = workspaces.flatMap((entry) =>
      entry.endsWith("/*")
        ? readdirSync(resolve(repoRoot, entry.slice(0, -2))).map((name) => entry.replace("*", name))
        : [entry],
    );
    const matches = (pattern: string, name: string) =>
      pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
    const npm = updates.filter((update) => update["package-ecosystem"] === "npm");
    expect(npm.map(({ directory }) => directory)).toEqual(["/", "/workers-compat"]);
    for (const { directory, groups = {} } of npm) {
      const names = (directory === "/" ? ["", ...folders] : [directory.slice(1)])
        .map((folder) => resolve(repoRoot, folder, "package.json"))
        .filter((file) => existsSync(file))
        .flatMap((file) => {
          const { dependencies, devDependencies } = JSON.parse(readFileSync(file, "utf8"));
          return Object.keys({ ...dependencies, ...devDependencies });
        });
      for (const [group, { patterns }] of Object.entries(groups))
        for (const pattern of patterns)
          expect(
            names.some((name) => matches(pattern, name)),
            `${group} of ${directory} names ${pattern}, which no package.json there has`,
          ).toBe(true);
    }
    // Dependabot puts a package into the first group that names it. Without update-types a group takes majors too.
    const groupOf = (name: string) =>
      Object.values(npm[0]!.groups!).find(({ patterns }) =>
        patterns.some((pattern) => matches(pattern, name)),
      );
    expect(groupOf("vitest")).toBeDefined();
    expect(groupOf("@vitest/coverage-v8")).toBe(groupOf("vitest"));
    expect(groupOf("vitest")).not.toHaveProperty("update-types");
    const plugin = npm[1]!.groups!["workers-tooling"]!.patterns;
    expect(plugin).toEqual(expect.arrayContaining(["@cloudflare/vitest-plugin", "vitest"]));
  });

  it("keeps the Node floor and leaves the majors of TypeScript and the Node types to a person", () => {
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
