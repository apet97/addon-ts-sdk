import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as fs from "node:fs";
import * as path from "node:path";

const require = createRequire(import.meta.url);
const tscBin = require.resolve("typescript/bin/tsc");
const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function typecheckFileList(): string {
  const out = execFileSync(
    process.execPath,
    [tscBin, "-p", "tsconfig.typecheck.json", "--listFilesOnly"],
    { cwd: pkgRoot, encoding: "utf8" },
  );
  return out.replace(/\\/g, "/");
}

describe("type-check gate integrity", () => {
  const files = typecheckFileList();
  const probeDir = path.join(pkgRoot, "tests", "types");
  const probes = fs.readdirSync(probeDir).filter((f) => f.endsWith(".probe.ts"));

  it("has at least the known type-state + fidelity probes on disk", () => {
    expect(probes).toContain("typestate.probe.ts");
    expect(probes).toContain("official-manifest.probe.ts");
    expect(probes.length).toBeGreaterThanOrEqual(2);
  });

  for (const probe of probes) {
    it(`actually compiles ${probe}`, () => {
      expect(files).toContain(`tests/types/${probe}`);
    });
  }
});
