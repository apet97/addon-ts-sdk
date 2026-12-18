import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  assertValidClockifyManifest,
  ClockifyManifestValidationError,
  normalizeClockifyManifestSchemaVersion,
  validateClockifyManifest,
  validateClockifyMarketplaceRules,
  type ClockifyManifestSchemaVersion,
} from "../src/index";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function minimalManifest(schemaVersion: ClockifyManifestSchemaVersion) {
  return {
    schemaVersion,
    key: "validator-test",
    name: "Validator Test",
    baseUrl: "https://example.com/addon",
    minimalSubscriptionPlan: "BASIC",
    scopes: [],
  };
}

describe("Clockify manifest validation", () => {
  it.each(["1.2", "1.3", "1.4", "1.5", "1.5.1", "1.6"] as const)(
    "validates supported schema version %s",
    (schemaVersion) => {
      const manifest = minimalManifest(schemaVersion);
      expect(validateClockifyManifest(manifest)).toEqual({ ok: true, value: manifest });
    },
  );

  it("preserves all-errors URI validation and normalized issue details", () => {
    const result = validateClockifyManifest({
      ...minimalManifest("1.5"),
      key: "",
      baseUrl: "http://",
    });

    expect(result).toMatchObject({ ok: false });
    if (result.ok) return;
    expect(result.issues).toEqual(
      expect.arrayContaining([
        {
          instancePath: "/key",
          schemaPath: "#/properties/key/minLength",
          keyword: "minLength",
          message: "must NOT have fewer than 2 characters",
        },
        {
          instancePath: "/baseUrl",
          schemaPath: "#/definitions/url/format",
          keyword: "format",
          message: 'must match format "uri"',
        },
      ]),
    );
  });

  it("counts Unicode code points for schema string lengths", () => {
    expect(validateClockifyManifest({ ...minimalManifest("1.5"), key: "😀" })).toMatchObject({
      ok: false,
      issues: [
        {
          instancePath: "/key",
          schemaPath: "#/properties/key/minLength",
          keyword: "minLength",
        },
      ],
    });
    expect(
      validateClockifyManifest({ ...minimalManifest("1.5"), name: "😀".repeat(50) }),
    ).toMatchObject({ ok: true });
    expect(
      validateClockifyManifest({ ...minimalManifest("1.5"), name: "😀".repeat(51) }),
    ).toMatchObject({
      ok: false,
      issues: [
        {
          instancePath: "/name",
          schemaPath: "#/properties/name/maxLength",
          keyword: "maxLength",
        },
      ],
    });
  });

  it("uses JSON deep equality for uniqueItems", () => {
    const component = {
      type: "widget",
      accessLevel: "EVERYONE",
      path: "/component",
      label: "Widget",
      options: { nested: [1, { enabled: true }] },
    };
    const result = validateClockifyManifest({
      ...minimalManifest("1.5"),
      components: [component, structuredClone(component)],
    });

    expect(result).toMatchObject({
      ok: false,
      issues: [
        {
          instancePath: "/components",
          schemaPath: "#/properties/components/uniqueItems",
          keyword: "uniqueItems",
          message: "must NOT have duplicate items (items ## 0 and 1 are identical)",
        },
      ],
    });
  });

  it("validates when runtime string code generation is disabled", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "clockify-validator-no-codegen-"));
    const probePath = join(tempDir, "probe.ts");
    const sourceEntrypoint = new URL("../src/index.ts", import.meta.url).href;
    writeFileSync(
      probePath,
      [
        'import assert from "node:assert/strict";',
        `import { validateClockifyManifest } from ${JSON.stringify(sourceEntrypoint)};`,
        `const valid = ${JSON.stringify(minimalManifest("1.5"))};`,
        "assert.deepEqual(validateClockifyManifest(valid), { ok: true, value: valid });",
        "assert.equal(validateClockifyManifest({ ...valid, key: '' }).ok, false);",
        "",
      ].join("\n"),
      "utf8",
    );

    try {
      const result = spawnSync(
        process.execPath,
        ["--disallow-code-generation-from-strings", "--import", "tsx", probePath],
        { cwd: packageRoot, encoding: "utf8" },
      );
      expect(
        { status: result.status, signal: result.signal, stderr: result.stderr },
        result.stdout,
      ).toEqual({ status: 0, signal: null, stderr: "" });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

const sidebar = { type: "sidebar", path: "/sidebar", label: "Sidebar", accessLevel: "EVERYONE" };
const baseSetting = { id: "rate", name: "Rate", accessLevel: "ADMINS", type: "NUMBER", value: 0 };

function withTabs(...tabs: Record<string, unknown>[]) {
  return {
    ...minimalManifest("1.5.1"),
    settings: { tabs: tabs.map((tab, i) => ({ name: "Tab", id: String(i), ...tab })) },
  };
}

describe("patch schema boundaries", () => {
  it.each([
    ["1.5", false, false],
    ["1.5.1", true, false],
    ["1.6", true, true],
  ] as const)("dispatches %s by its exact version", (version, started, uiBlocks) => {
    const manifest = minimalManifest(version);
    const withWebhook = {
      ...manifest,
      webhooks: [{ event: "TIME_OFF_REQUEST_STARTED", path: "/started" }],
    };
    const withComponent = {
      ...manifest,
      components: [{ ...sidebar, type: "timeentries.action.uiblocks" }],
    };
    expect(validateClockifyManifest(withWebhook).ok).toBe(started);
    expect(validateClockifyManifest(withComponent).ok).toBe(uiBlocks);
    if (started) assertValidClockifyManifest(withWebhook);
    else
      expect(() => assertValidClockifyManifest(withWebhook)).toThrow(
        ClockifyManifestValidationError,
      );
  });

  it("compares null-prototype objects and method-shaped JSON keys by content", () => {
    const fields = { ...sidebar, valueOf: "plain data", toString: 12, constructor: "field" };
    const first = Object.assign(Object.create(null), fields);
    const manifest = { ...minimalManifest("1.5.1"), components: [first, { ...fields }] };
    expect(validateClockifyManifest(manifest)).toMatchObject({
      ok: false,
      issues: [{ instancePath: "/components", keyword: "uniqueItems" }],
    });
    expect(
      validateClockifyManifest({ ...manifest, components: [first, { ...fields, path: "/other" }] })
        .ok,
    ).toBe(true);
  });

  it("reports unreadable values at version discovery and during validation", () => {
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const throwing = {
      ...minimalManifest("1.5.1"),
      get key() {
        throw Error("private detail");
      },
    };
    for (const value of [revoked.proxy, throwing]) {
      for (const validate of [validateClockifyManifest, validateClockifyMarketplaceRules]) {
        expect(validate(value)).toMatchObject({
          ok: false,
          issues: [{ instancePath: "", keyword: "type" }],
        });
      }
    }
  });
});

describe("schema version normalization", () => {
  it("returns a copy with the caller-selected version and retains matching versions", () => {
    const { schemaVersion, ...manifest } = minimalManifest("1.5.1");
    const input = Object.freeze(manifest);
    const normalized = normalizeClockifyManifestSchemaVersion(input, schemaVersion);
    expect(input).not.toHaveProperty("schemaVersion");
    expect(normalized).toEqual(minimalManifest("1.5.1"));
    expect(validateClockifyManifest(normalized).ok).toBe(true);
    expect(normalizeClockifyManifestSchemaVersion(normalized, schemaVersion)).toEqual(normalized);
  });

  it("rejects conflicts, invalid version arguments, and non-record inputs", () => {
    expect(() => normalizeClockifyManifestSchemaVersion({ schemaVersion: "1.5" }, "1.5.1")).toThrow(
      /Conflicting/,
    );
    expect(() =>
      normalizeClockifyManifestSchemaVersion({}, "1.7" as ClockifyManifestSchemaVersion),
    ).toThrow(/Unsupported/);
    for (const value of [null, 42, "manifest", [], new Date()] as unknown[]) {
      expect(() =>
        normalizeClockifyManifestSchemaVersion(value as Record<string, unknown>, "1.5.1"),
      ).toThrow(TypeError);
    }
  });
});

describe("Marketplace manifest rules", () => {
  it("accepts 20 webhooks and one sidebar, and reports both limits when exceeded", () => {
    const webhooks = Array.from({ length: 20 }, (_, i) => ({
      event: "TIME_ENTRY_SPLIT",
      path: "/hook/" + i,
    }));
    const manifest = { ...minimalManifest("1.5.1"), webhooks, components: [sidebar] };
    expect(validateClockifyMarketplaceRules(manifest)).toEqual({ ok: true, value: manifest });
    const excessive = {
      ...manifest,
      webhooks: [...webhooks, { ...webhooks[0], path: "/extra" }],
      components: [sidebar, { ...sidebar, path: "/extra" }],
    };
    expect(validateClockifyManifest(excessive).ok).toBe(true);
    expect(validateClockifyMarketplaceRules(excessive)).toMatchObject({
      ok: false,
      issues: [{ instancePath: "/webhooks" }, { instancePath: "/components" }],
    });
  });

  it("requires a setting or populated group in every structured tab", () => {
    for (const empty of [{}, { settings: [], groups: [] }]) {
      const manifest = withTabs(empty);
      expect(validateClockifyManifest(manifest).ok).toBe(true);
      expect(validateClockifyMarketplaceRules(manifest)).toMatchObject({
        ok: false,
        issues: [{ instancePath: "/settings/tabs/0" }],
      });
    }
    const group = { id: "group", title: "Group", settings: [baseSetting] };
    expect(validateClockifyMarketplaceRules(withTabs({ groups: [group] })).ok).toBe(true);
    expect(
      validateClockifyMarketplaceRules(withTabs({ groups: [{ ...group, settings: [] }] })).ok,
    ).toBe(false);
    expect(
      validateClockifyMarketplaceRules({ ...minimalManifest("1.5.1"), settings: "/settings" }).ok,
    ).toBe(true);
  });

  it("rejects setting IDs reused across tabs and groups at the duplicate's path", () => {
    const manifest = withTabs(
      { settings: [baseSetting] },
      { groups: [{ id: "group", title: "Group", settings: [baseSetting] }] },
    );
    expect(validateClockifyMarketplaceRules(manifest)).toMatchObject({
      ok: false,
      issues: [{ instancePath: "/settings/tabs/1/groups/0/settings/0/id" }],
    });
  });

  it.each([
    ["DROPDOWN_SINGLE", "a", { options: [{ label: "A", value: "a" }] }, true],
    ["DROPDOWN_MULTIPLE", ["a"], { options: [{ label: "A", value: "a" }] }, true],
    ["DROPDOWN_SINGLE", "a", {}, false],
    ["DROPDOWN_SINGLE", "a", { options: [] }, false],
    ["DROPDOWN_SINGLE", "a", { options: [null] }, false],
    ["DROPDOWN_SINGLE", "a", { options: [{ label: " ", value: "a" }] }, false],
    ["DROPDOWN_SINGLE", "a", { options: [{ label: "A", value: "" }] }, false],
    ["DROPDOWN_SINGLE", "b", { options: [{ label: "A", value: "a" }] }, false],
    ["DROPDOWN_MULTIPLE", ["a", "b"], { options: [{ label: "A", value: "a" }] }, false],
    ["DROPDOWN_SINGLE", ["a"], { allowedValues: ["a"] }, false],
    ["DROPDOWN_MULTIPLE", "a", { allowedValues: ["a"] }, false],
    ["DROPDOWN_SINGLE", "a", { allowedValues: ["a"] }, true],
    ["DROPDOWN_MULTIPLE", ["a"], { allowedValues: ["a"] }, true],
    ["DROPDOWN_SINGLE", "a", { allowedValues: [] }, false],
    ["DROPDOWN_SINGLE", "a", { allowedValues: ["a", " "] }, false],
    ["CHECKBOX", false, {}, true],
    ["CHECKBOX", "false", {}, false],
    ["NUMBER", 0, {}, true],
    ["NUMBER", Infinity, {}, false],
    ["TXT", 42, {}, false],
    ["LINK", false, {}, false],
    ["USER_DROPDOWN_SINGLE", true, {}, false],
    ["USER_DROPDOWN_MULTIPLE", ["id"], {}, true],
    ["USER_DROPDOWN_MULTIPLE", "id", {}, false],
  ] as const)("checks %s default %j with %j", (type, value, options, valid) => {
    const manifest = withTabs({ settings: [{ ...baseSetting, type, value, ...options }] });
    expect(validateClockifyMarketplaceRules(manifest).ok).toBe(valid);
  });
});
