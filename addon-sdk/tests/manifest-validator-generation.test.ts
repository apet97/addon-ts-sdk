import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const generatorPath = join(packageRoot, "scripts", "generate-clockify-manifest.ts");
const committedValidatorsPath = join(
  packageRoot,
  "src",
  "clockify",
  "generated",
  "manifest-validators.ts",
);

function generate(outDir: string, schemasDir?: string) {
  const schemaArgs = schemasDir ? ["--schemas-dir", schemasDir] : [];
  return spawnSync(
    process.execPath,
    ["--import", "tsx", generatorPath, "--out-dir", outDir, ...schemaArgs],
    {
      cwd: packageRoot,
      encoding: "utf8",
    },
  );
}

function generateInto(outDir: string, schemasDir?: string): string {
  const result = generate(outDir, schemasDir);
  expect(
    { status: result.status, signal: result.signal, stderr: result.stderr },
    result.stdout,
  ).toEqual({ status: 0, signal: null, stderr: "" });

  const validatorsPath = join(outDir, "manifest-validators.ts");
  expect(existsSync(validatorsPath)).toBe(true);
  return existsSync(validatorsPath) ? readFileSync(validatorsPath, "utf8") : "";
}

describe("generated manifest validators", () => {
  it("commits self-contained validators with legal provenance and no runtime compiler imports", async () => {
    expect(existsSync(committedValidatorsPath)).toBe(true);
    if (!existsSync(committedValidatorsPath)) return;

    const source = readFileSync(committedValidatorsPath, "utf8");
    for (const version of ["1_2", "1_3", "1_4", "1_5", "1_5_1", "1_6"]) {
      expect(source).toContain(`export const validateManifest${version}`);
    }
    expect(source).toContain("clockifyUnicodeLength");
    expect(source).toContain("clockifyJsonDeepEqual");
    expect(source).toContain("clockifyUriFormat");
    expect(source.includes("AJV")).toBe(true);
    expect(source.includes("fast-deep-equal")).toBe(true);
    expect(source.includes("THIRD_PARTY_NOTICES.md")).toBe(true);
    expect(source).not.toContain("ajv/dist/runtime");
    const inspectorUrl = new URL("../../scripts/javascript-runtime-inspection.mjs", import.meta.url)
      .href;
    const { inspectRuntimeJavaScript } = await import(inspectorUrl);
    expect(inspectRuntimeJavaScript(source, { forbidImports: true })).toEqual([]);
  });

  it("generates byte-identical validators across clean output directories", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "clockify-validator-generation-"));

    try {
      const first = generateInto(join(tempRoot, "first"));
      const second = generateInto(join(tempRoot, "second"));
      expect(first).toBe(second);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  }, 15_000);
});

describe("schema-driven generator inputs", () => {
  it("uses provenance, quotes enum literals and groups inline union array items", () => {
    const root = mkdtempSync(join(tmpdir(), "clockify-generator-inputs-"));
    try {
      const version = "1.5.1";
      const schema = JSON.parse(
        readFileSync(join(packageRoot, "schemas", "clockify-manifests", version + ".json"), "utf8"),
      );
      const literal = 'odd"quote\\slash';
      schema.definitions.minimalSubscriptionPlan.enum.push(literal);
      schema.properties.choices = {
        type: "array",
        items: { type: "string", enum: ["first", "second"] },
      };
      writeFileSync(join(root, version + ".json"), JSON.stringify(schema));
      writeFileSync(
        join(root, "provenance.json"),
        JSON.stringify({
          supportedVersions: [version],
          schemas: { [version]: { file: version + ".json" } },
        }),
      );
      const out = join(root, "out");
      generateInto(out, root);
      expect(readdirSync(out).sort()).toEqual([
        "index.ts",
        "manifest-schemas.ts",
        "manifest-validators.ts",
        "v1_5_1.ts",
      ]);
      const model = readFileSync(join(out, "v1_5_1.ts"), "utf8");
      expect(model).toContain('choices?: Array<"first" | "second">');
      expect(model).toContain(
        "return this.minimalSubscriptionPlan(" + JSON.stringify(literal) + ");",
      );
      const probe = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "-e",
          "const model = require(process.argv[1]); const value = process.argv[2]; " +
            'require("node:assert/strict").equal(model.ClockifyMinimalSubscriptionPlan[value], value); ' +
            'const manifest = model.ClockifyManifest.builder().key("test").name("Test").baseUrl("https://example.com")[process.argv[3]]().build(); ' +
            'require("node:assert/strict").equal(manifest.minimalSubscriptionPlan, value);',
          join(out, "v1_5_1.ts"),
          literal,
          'requireOdd"quote\\slashPlan',
        ],
        { cwd: packageRoot, encoding: "utf8" },
      );
      expect(probe.status, probe.stderr).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects an invalid final schema before touching existing output", () => {
    const root = mkdtempSync(join(tmpdir(), "clockify-generator-invalid-"));
    try {
      const schema = JSON.parse(
        readFileSync(join(packageRoot, "schemas", "clockify-manifests", "1.5.json"), "utf8"),
      );
      writeFileSync(join(root, "1.5.json"), JSON.stringify(schema));
      writeFileSync(
        join(root, "1.5.1.json"),
        JSON.stringify({ ...schema, version: "1.5.1", type: "invalid-type" }),
      );
      writeFileSync(
        join(root, "provenance.json"),
        JSON.stringify({
          supportedVersions: ["1.5", "1.5.1"],
          schemas: { "1.5": { file: "1.5.json" }, "1.5.1": { file: "1.5.1.json" } },
        }),
      );
      const out = join(root, "out");
      mkdirSync(out);
      writeFileSync(join(out, "v1_5.ts"), "original");
      const result = generate(out, root);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("schema is invalid");
      expect(readdirSync(out)).toEqual(["v1_5.ts"]);
      expect(readFileSync(join(out, "v1_5.ts"), "utf8")).toBe("original");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
