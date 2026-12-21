import { describe, expect, it } from "vitest";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as fs from "node:fs";
import * as path from "node:path";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const generatedDir = path.join(pkgRoot, "src", "clockify", "generated");

function generatedFileMtimes(): Record<string, number> {
  return Object.fromEntries(
    fs
      .readdirSync(generatedDir)
      .filter((fileName) => fileName.endsWith(".ts"))
      .sort()
      .map((fileName) => [fileName, fs.statSync(path.join(generatedDir, fileName)).mtimeMs]),
  );
}

describe("generated verification", () => {
  it("checks generated manifest files without rewriting the tracked files", () => {
    const before = generatedFileMtimes();

    execFileSync("npm", ["run", "verify:generated"], {
      cwd: pkgRoot,
      encoding: "utf8",
      stdio: "pipe",
    });

    expect(generatedFileMtimes()).toEqual(before);
    // The helper-operations check type-checks the SDK source: 3 s alone, more than 15 s beside the other test files on CI.
  }, 60_000);
});

it.each(["generator failure", "content drift"])(
  "removes its temp directory after %s",
  (failure) => {
    const fixture = fs.mkdtempSync(path.join(tmpdir(), "clockify-verifier-fixture-"));
    try {
      const scripts = path.join(fixture, "scripts");
      const scratch = path.join(fixture, "tmp");
      const committed = path.join(fixture, "src", "clockify", "generated");
      fs.mkdirSync(scripts);
      fs.mkdirSync(scratch);
      fs.mkdirSync(committed, { recursive: true });
      fs.symlinkSync(
        path.join(pkgRoot, "..", "node_modules"),
        path.join(fixture, "node_modules"),
        "dir",
      );
      const verifier = path.join(scripts, "verify-generated.cjs");
      fs.copyFileSync(path.join(pkgRoot, "scripts", "verify-generated.cjs"), verifier);
      fs.writeFileSync(path.join(committed, "model.ts"), "old");
      const generator =
        failure === "generator failure"
          ? 'throw Error("fixture generator failure");'
          : [
              'const fs = require("node:fs");',
              'const dir = process.argv[process.argv.indexOf("--out-dir") + 1];',
              "fs.mkdirSync(dir);",
              'fs.writeFileSync(require("node:path").join(dir, "model.ts"), "fresh");',
            ].join("\n");
      fs.writeFileSync(path.join(scripts, "generate-clockify-manifest.ts"), generator);
      const result = spawnSync(process.execPath, [verifier], {
        env: { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch },
        cwd: fixture,
        encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        failure === "generator failure" ? "fixture generator failure" : "DRIFT: model.ts",
      );
      expect(
        fs.readdirSync(scratch).filter((name) => name.startsWith("clockify-addon-generated-")),
      ).toEqual([]);
    } finally {
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  },
);
