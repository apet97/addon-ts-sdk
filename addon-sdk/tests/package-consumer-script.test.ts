import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  installedJsExports,
  verifyInstalledDocs,
  verifyStandalonePeers,
} from "../scripts/verify-package-consumer.mjs";
import { resolve } from "node:path";

describe("package consumer verification script", () => {
  const packageRoot = process.cwd();
  const repoRoot = resolve(packageRoot, "..");

  it("enumerates newly advertised runtime modules and validates shipped docs in place", async () => {
    const dir = mkdtempSync(resolve(tmpdir(), "addon-package-probe-"));
    try {
      mkdirSync(resolve(dir, "docs/nested"), { recursive: true });
      mkdirSync(resolve(dir, "dist/tools"), { recursive: true });
      writeFileSync(
        resolve(dir, "package.json"),
        JSON.stringify({
          name: "pkg",
          exports: {
            ".": { import: { types: "./index.d.ts", default: "./index.js" } },
            "./new": "./dist/new.mjs",
            "./more/*": "./dist/tools/*.js",
            "./schema": "./schema.json",
            "./types": { types: "./index.d.ts" },
          },
        }),
      );
      writeFileSync(resolve(dir, "dist/tools/extra.js"), "");
      expect(installedJsExports(dir)).toEqual(["pkg", "pkg/more/extra", "pkg/new"]);
      writeFileSync(resolve(dir, "docs/nested/readme.md"), "[Guide](../guide.md)");
      await expect(verifyInstalledDocs(dir)).rejects.toThrow(/missing link target/);
      writeFileSync(resolve(dir, "docs/guide.md"), "# Guide");
      await expect(verifyInstalledDocs(dir)).resolves.toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("requires standalone installs to exclude every optional peer", () => {
    const dir = mkdtempSync(resolve(".consumer-peers-"));
    try {
      const { peerDependenciesMeta } = JSON.parse(
        readFileSync(resolve(packageRoot, "package.json"), "utf8"),
      );
      expect(() => verifyStandalonePeers(dir)).not.toThrow();
      for (const peer of Object.keys(peerDependenciesMeta)) {
        if (!peerDependenciesMeta[peer].optional) continue;
        for (const base of [dir, resolve(dir, "node_modules/@apet97/clockify-addon-sdk")]) {
          const dependency = resolve(base, "node_modules", peer);
          mkdirSync(dependency, { recursive: true });
          expect(() => verifyStandalonePeers(dir)).toThrow(peer);
          rmSync(dependency, { recursive: true });
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is wired as a root/package gate without recursively running prepack", () => {
    const scriptPath = resolve(packageRoot, "scripts", "verify-package-consumer.mjs");
    const packageJson = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));
    const rootPackageJson = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8"));
    const script = readFileSync(scriptPath, "utf8");

    expect(existsSync(scriptPath)).toBe(true);
    expect(packageJson.scripts["verify:package-consumer"]).toBe(
      "node scripts/verify-package-consumer.mjs",
    );
    expect(rootPackageJson.scripts["verify:deps"]).toBe("npm ls --workspaces --depth=0");
    expect(rootPackageJson.scripts["verify:package-consumer"]).toBe(
      "npm run verify:package-consumer -w @apet97/clockify-addon-sdk",
    );
    expect(packageJson.scripts["verify:package-lint"]).toBe("node scripts/verify-package-lint.mjs");
    expect(rootPackageJson.scripts["verify:package-lint"]).toBe(
      "npm run verify:package-lint -w @apet97/clockify-addon-sdk",
    );
    expect(rootPackageJson.scripts["ci:verify"]).toContain("npm run verify:package-lint");
    expect(rootPackageJson.scripts["ci:verify"]).toContain("npm run verify:deps");
    expect(rootPackageJson.scripts["ci:verify"]).toContain("npm run verify:package-consumer");
    expect(script).toContain("--ignore-scripts");
    expect(script).toContain("cpSync");
    expect(script).toContain("tsc");
    expect(script).toContain("tsconfig.json");
    expect(script).toContain("smoke.cts");
    expect(script).toContain("import sdk = require");
    expect(script).toContain("cts-consumer");
    expect(script).toContain("typeRoots: [typesRoot]");
    expect(script).toContain('types: ["node"]');
    expect(script).toContain("undici-types");
    expect(script).toContain("@ts-expect-error");
    expect(script).toContain("const esmClaims = await new ClockifySignatureParser");
    expect(script).toContain("const cjsClaims = await new sdk.ClockifySignatureParser");
    expect(script.includes("THIRD_PARTY_NOTICES.md")).toBe(true);
    expect(script.includes("Copyright (c) 2015-2021 Evgeny Poberezkin")).toBe(true);
    expect(script.includes("Copyright (c) 2017 Evgeny Poberezkin")).toBe(true);
    expect(script.includes("ships third-party notices")).toBe(true);
    expect(script).toContain("signs/verifies test tokens");
  });
});
