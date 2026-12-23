import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { releaseLine, releaseLineReport } from "../../scripts/release-preflight.mjs";
import {
  manifestMismatches,
  quickStartFlows,
  runQuickStart,
} from "../../scripts/verify-registry-consumer.mjs";
import { parsePin, readPin } from "../../scripts/sdk-pin.mjs";
import { ciSteps } from "./ci-steps.js";

const repoRoot = resolve(import.meta.dirname, "../..");
const read = (name: string) => readFileSync(resolve(repoRoot, name), "utf8");
const fence = "```";
const changelog = (unreleased: string, candidate = "") => `# Changelog

## [Unreleased]

${unreleased}

## [0.15.0] — Local candidate

${candidate}

## [0.14.0] — 2026-12-14

### Breaking changes

- An old change.
`;
const breaking = "### Breaking changes\n\n- `description` can be null.\n- `start` is required.";

describe("packed quick starts", () => {
  it("keeps a README install out of an enclosing npm project", async () => {
    const parent = mkdtempSync(resolve(tmpdir(), "quick-start-parent-"));
    try {
      const manifest = { name: "quick-start-fixture", version: "1.0.0" };
      const before = JSON.stringify({ private: true, name: "parent" });
      writeFileSync(resolve(parent, "package.json"), before);
      mkdirSync(resolve(parent, "fixture"));
      writeFileSync(resolve(parent, "fixture/package.json"), JSON.stringify(manifest));
      const ranges = new Set<string>();
      await runQuickStart(
        "local install",
        // npm pack --dry-run passes its flag through prepack. This local fixture
        // needs a real install to show which project npm changed.
        [
          {
            command:
              "npm install --dry-run=false --offline --ignore-scripts --no-audit --no-fund ../fixture",
          },
        ],
        parent,
        [{ manifest }],
        { ranges },
      );
      expect(ranges.size).toBe(1);
      expect(readFileSync(resolve(parent, "package.json"), "utf8")).toBe(before);
      expect(
        readdirSync(parent)
          .filter((file) => !file.startsWith("flow-"))
          .sort(),
      ).toEqual(["fixture", "package.json"]);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("waits for a server that answers 503 while it opens its database", async () => {
    const parent = mkdtempSync(resolve(tmpdir(), "quick-start-503-"));
    const server = `import { createServer } from "node:http";
      let asked = 0;
      createServer((request, response) => {
        if (request.url !== "/manifest") return response.writeHead(404).end();
        if (++asked < 3) return response.writeHead(503).end();
        response.end(JSON.stringify({ key: "slow-start", baseUrl: "https://quick-start.example" }));
      }).listen(process.env.PORT, "127.0.0.1");`;
    try {
      const served: string[] = [];
      await runQuickStart(
        "slow start",
        [
          { file: "server.mjs", body: server },
          {
            file: "package.json",
            body: JSON.stringify({ private: true, scripts: { start: "node server.mjs" } }),
          },
          { command: "npm start" },
        ],
        parent,
        [],
        { ranges: new Set<string>(), served },
      );
      expect(served).toEqual(["slow-start on Node: /manifest"]);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("reads marked blocks in document order and leaves unmarked blocks out", () => {
    const flows = quickStartFlows({
      "a.md": `${fence}bash quick-start=one\nnpm create x@latest app\ncd app\n# configure\n\nnpm start\n${fence}\n\n${fence}bash\ncurl $PUBLIC_BASE_URL/manifest\n${fence}\n\n${fence}json quick-start=two:spec.json\n{ "a": 1 }\n${fence}\n\n${fence}bash quick-start=one\ncurl http://localhost:8080/manifest\n${fence}\n`,
      "b.md": `${fence}bash quick-start=one\nnpm install x\n${fence}\n`,
    });
    expect([...flows]).toEqual([
      [
        "a.md one",
        [
          { command: "npm create x@latest app" },
          { command: "cd app" },
          { command: "npm start" },
          { command: "curl http://localhost:8080/manifest" },
        ],
      ],
      ["a.md two", [{ file: "spec.json", body: '{ "a": 1 }\n' }]],
      ["b.md one", [{ command: "npm install x" }]],
    ]);
  });

  it("runs the documented spec quick start with both peers of the creator", () => {
    const flows = quickStartFlows({
      "create-clockify-addon/README.md": read("create-clockify-addon/README.md"),
    });
    const spec = flows.get("create-clockify-addon/README.md spec");
    expect(spec?.[0]).toMatchObject({ file: "addon.spec.json" });
    expect(spec?.[1]).toEqual({
      command:
        "npx -p create-clockify-addon@2 -p @apet97/clockify-addon-sdk -p @apet97/clockify115-sdk create-clockify-addon ./entry-audit --spec ./addon.spec.json",
    });
    for (const document of ["README.md", "addon-sdk/README.md", "docs/getting-started.md"])
      expect(quickStartFlows({ [document]: read(document) }).size).toBeGreaterThan(0);
  });

  it("reads one clockify-ts-sdk commit from the pin file", () => {
    const ref = "35814968fa168d56fb5f2db79494b6b8e1fa1ee3";
    expect(parsePin(ref + "\n")).toBe(ref);
    for (const text of ["", "main\n", ref + "\n" + ref + "\n", ref.slice(1)])
      expect(() => parsePin(text)).toThrow(/must hold one 40-character clockify-ts-sdk commit/);
    expect(readPin(repoRoot)).toMatch(/^[0-9a-f]{40}$/);
    for (const name of [".github/workflows/ci.yml", ".github/workflows/workers-compat.yml"])
      expect(read(name)).not.toMatch(/CLOCKIFY_TS_SDK_REF:\s*[0-9a-f]/);
  });

  it("puts breaking changes on a new release line under the 0.x minor rule", () => {
    expect(["0.15.0", "0.15.3", "1.4.0", "2.0.0"].map(releaseLine)).toEqual([
      "0.15",
      "0.15",
      "1",
      "2",
    ]);
    const client = { name: "@apet97/clockify115-sdk", version: "0.15.0" };
    expect(
      releaseLineReport({
        ...client,
        published: ["0.13.0", "0.14.0"],
        changelog: changelog(breaking),
      }),
    ).toBe(
      "@apet97/clockify115-sdk 0.15.0 (local candidate, line 0.15): 2 breaking changes; npm has 0.14.0 on line 0.14.",
    );
    expect(
      releaseLineReport({ ...client, published: [], changelog: changelog("", breaking) }),
    ).toBe(
      "@apet97/clockify115-sdk 0.15.0 (local candidate, line 0.15): 2 breaking changes; no earlier version on npm.",
    );
    expect(() =>
      releaseLineReport({
        ...client,
        published: ["0.14.0", "0.15.0"],
        changelog: changelog(breaking),
      }),
    ).toThrow("0.15.0 has 2 breaking changes. Release them on a new line after 0.15.0.");
    expect(() =>
      releaseLineReport({
        ...client,
        version: "0.14.1",
        published: ["0.14.0"],
        changelog: changelog(breaking).replace("[0.15.0]", "[0.14.1]"),
      }),
    ).toThrow("0.14.1 has 2 breaking changes");
    expect(() =>
      releaseLineReport({
        name: "@apet97/clockify-addon-sdk",
        version: "1.4.0",
        published: ["1.3.1"],
        changelog: changelog(breaking),
      }),
    ).toThrow("1.4.0 has 2 breaking changes");
  });

  it("compares a served manifest with the base URL and the key fields of the spec", () => {
    const spec = {
      key: "entry-audit",
      name: "Entry audit",
      components: { audit: { type: "sidebar" }, chart: { type: "widget" } },
      webhooks: {
        count: { events: ["NEW_TIME_ENTRY", "TIME_ENTRY_UPDATED"] },
        stop: { events: "TIME_ENTRY_UPDATED" },
      },
      settings: { kind: "hosted" },
    };
    const manifest = {
      key: "entry-audit",
      name: "Entry audit",
      baseUrl: "https://quick-start.example",
      components: [{ type: "widget" }, { type: "sidebar" }],
      webhooks: [{ event: "TIME_ENTRY_UPDATED" }, { event: "NEW_TIME_ENTRY" }],
      settings: "/settings",
    };
    expect(manifestMismatches(manifest, "https://quick-start.example", spec)).toEqual([]);
    expect(
      manifestMismatches(
        {
          ...manifest,
          key: "other",
          baseUrl: "https://addon.invalid",
          components: [{ type: "sidebar" }],
          webhooks: [{ event: "NEW_TIME_ENTRY" }],
          settings: undefined,
        },
        "https://quick-start.example",
        spec,
      ),
    ).toEqual([
      "baseUrl is https://addon.invalid, not https://quick-start.example.",
      "key is other, not entry-audit.",
      "component types are sidebar, not sidebar, widget.",
      "webhook events are NEW_TIME_ENTRY, not NEW_TIME_ENTRY, TIME_ENTRY_UPDATED.",
      "settings are none, not declared.",
    ]);
    expect(
      manifestMismatches(
        { key: "any", baseUrl: "https://addon.invalid" },
        "https://quick-start.example",
      ),
    ).toEqual(["baseUrl is https://addon.invalid, not https://quick-start.example."]);
  });

  it("reports a served manifest that keeps the placeholder key", () => {
    expect(
      manifestMismatches(
        { key: "replace-with-your-unique-addon-key", baseUrl: "https://quick-start.example" },
        "https://quick-start.example",
      ),
    ).toEqual(["key is replace-with-your-unique-addon-key, not a unique key."]);
  });

  it("runs the packed quick starts in the root gate", () => {
    const scripts = JSON.parse(read("package.json")).scripts as Record<string, string>;
    expect(scripts["verify:quick-start"]).toBe(
      "node scripts/verify-registry-consumer.mjs --packed",
    );
    expect(ciSteps("ci:verify")).toContain("npm run verify:quick-start");
  });
});
