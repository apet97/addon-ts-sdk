import { spawn, spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  writeFile,
  stat,
  symlink,
  unlink,
  rename,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { Ajv } from "ajv";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import schema from "../../create-clockify-addon/addon.spec.schema.json" with { type: "json" };
import { compileSpec } from "../../create-clockify-addon/src/compile.mjs";
import { validateSpec } from "../../create-clockify-addon/src/schema.mjs";
import { digest } from "../../create-clockify-addon/src/text.mjs";
import {
  scaffoldClockifyAddon,
  generateFromSpec,
  doctorAddonSpec,
  checkGeneratedAddon,
  checkAddonReadiness,
  startAddonStudio,
} from "../../create-clockify-addon/src/index.mjs";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open), rename: vi.fn(fs.rename) };
});

const creatorBin = resolve(
  import.meta.dirname,
  "../../create-clockify-addon/bin/create-clockify-addon.mjs",
);

const readinessTimeoutMs = 120_000;
// Tests that run the creator or tsc spend their time in child processes, which a loaded machine slows several
// times over. Their limit only has to catch a hang.
const childProcessTimeoutMs = 300_000;

function runCreator(args: readonly string[]): Promise<{
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly stdout: string;
}> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [creatorBin, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (exitCode) => resolveResult({ exitCode, stderr, stdout }));
  });
}

describe("create-clockify-addon", () => {
  it("ships a typed programmatic export and a real workspace test command", async () => {
    const packageJson = JSON.parse(
      await readFile(
        resolve(import.meta.dirname, "../../create-clockify-addon/package.json"),
        "utf8",
      ),
    );

    expect(packageJson.types).toBe("./src/index.d.ts");
    expect(packageJson.exports).toEqual({
      ".": { types: "./src/index.d.ts", import: "./src/index.mjs" },
      "./addon.spec.schema.json": "./addon.spec.schema.json",
    });
    expect(packageJson.files).toContain("addon.spec.schema.json");
    expect(packageJson.scripts.test).toBe(
      "npm test -w @apet97/clockify-addon-sdk -- tests/creator.test.ts",
    );
  });

  it("scaffolds with a default sdkSpec that matches the current addon-sdk package version", async () => {
    const addonSdkPackageJson = JSON.parse(
      await readFile(resolve(import.meta.dirname, "../package.json"), "utf8"),
    );
    const parent = await mkdtemp(join(tmpdir(), "clockify-addon-creator-"));
    const directory = join(parent, "default-spec-addon");
    try {
      await scaffoldClockifyAddon({ directory, runtime: "node", features: "minimal" });
      const packageJson = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));

      expect(packageJson.dependencies["@apet97/clockify-addon-sdk"]).toBe(
        `^${addonSdkPackageJson.version}`,
      );
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it.each(["node", "worker"] as const)("creates a fail-closed %s project", async (runtime) => {
    const parent = await mkdtemp(join(tmpdir(), "clockify-addon-creator-"));
    const directory = join(parent, `${runtime}-addon`);
    try {
      await scaffoldClockifyAddon({ directory, runtime, features: "all", sdkSpec: "^1.0.0" });
      const packageJson = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
      const source = await readFile(join(directory, "src", "addon.ts"), "utf8");
      const bootstrap = await readFile(join(directory, "src", "index.ts"), "utf8");
      const env = await readFile(join(directory, ".env.example"), "utf8");
      const readme = await readFile(join(directory, "README.md"), "utf8");

      expect(packageJson.dependencies["@apet97/clockify-addon-sdk"]).toBe("^1.0.0");
      expect(source).toContain("PUBLIC_BASE_URL");
      expect(bootstrap).toContain(
        `@apet97/clockify-addon-sdk/adapters/${runtime === "node" ? "node" : "fetch"}`,
      );
      expect(bootstrap).toContain('from "./addon.js"');
      expect(source).not.toContain("@apet97/clockify-addon-sdk/adapters/");
      expect(source).not.toContain("demo-token");
      expect(source).toContain("ALLOW_EPHEMERAL_STORAGE");
      expect(source).toContain("withClockifyInstalledLifecycleRequest");
      expect(source).toContain("getExpectedWebhookAuthToken");
      expect(source).toContain("createClockifyInstallationWebhookTokenLookup");
      expect(source).toContain("finalizeClockifyAddon(addon)");
      expect(source).not.toContain(".components([component])");
      expect(source).not.toContain(".lifecycle([installed, deleted])");
      expect(source).not.toContain(".webhooks([webhook])");
      expect(env).toContain("PUBLIC_BASE_URL=https://");
      for (const heading of [
        "## Run locally",
        "## Configure Clockify",
        "## Request flow",
        "## Before production",
      ]) {
        expect(readme).toContain(heading);
      }
      expect(readme).toContain(runtime === "node" ? "npm start" : "wrangler dev");
      expect(readme).toContain("PUBLIC_BASE_URL");
      expect(readme).toContain("CLOCKIFY_PARENT_ORIGIN");
      expect(readme).toContain("replace-with-your-unique-addon-key");
      expect(readme).toContain("persistent encrypted installation store");
      expect(readme).toContain("GET /manifest");
      expect(readme).toContain("/component");
      for (const event of ["INSTALLED", "NEW_TIME_ENTRY", "DELETED"]) {
        expect(readme).toContain(event);
      }
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it.each(["1.5", "1.5.1", "1.6"])(
    "generates a %s Worker with the supplied metadata",
    async (version) => {
      const parent = await mkdtemp(join(tmpdir(), "clockify-schema-"));
      const directory = join(parent, "team_tools");
      try {
        const result = await runCreator([
          directory,
          "--runtime",
          "worker",
          "--schema-version",
          version,
          "--key",
          "team-tools",
          "--name",
          'Team "tools"',
          "--plan",
          "pro",
        ]);
        expect(result.exitCode, result.stderr).toBe(0);
        const source = await readFile(join(directory, "src/addon.ts"), "utf8");
        const builder = "v" + version.replaceAll(".", "_") + "Builder()";
        for (const descriptor of [
          "ClockifyManifest",
          "ClockifyComponent",
          "ClockifyWebhook",
          "ClockifyLifecycleEvent",
        ]) {
          expect(source).toContain(descriptor + "." + builder);
        }
        expect(source).toContain('.key("team-tools")');
        expect(source).toContain(".name(" + JSON.stringify('Team "tools"') + ")");
        expect(source).toContain('.minimalSubscriptionPlan("PRO")');
        expect(await readFile(join(directory, "wrangler.toml"), "utf8")).toContain(
          'name = "team-tools"',
        );
        expect(
          JSON.parse(await readFile(join(directory, "tsconfig.json"), "utf8")).compilerOptions.lib,
        ).toEqual(["ES2022", "WebWorker"]);
        const ignores = (await readFile(join(directory, ".gitignore"), "utf8")).split("\n");
        expect(ignores).toEqual(
          expect.arrayContaining([
            ".env",
            ".env.*",
            "!.env.example",
            ".dev.vars",
            "node_modules/",
            "dist/",
            ".wrangler/",
          ]),
        );
      } finally {
        await rm(parent, { recursive: true, force: true });
      }
    },
  );

  it("rolls back its files after a concurrent writer claims a target", async () => {
    const directory = await mkdtemp(join(tmpdir(), "clockify-exclusive-"));
    const { open: openFile } =
      await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const collision = join(directory, "src/addon.ts");
    vi.mocked(open).mockImplementation(async (path, flags, mode) => {
      if (path === collision) await writeFile(collision, "owned by another writer", { flag: "wx" });
      return openFile(path, flags, mode);
    });
    try {
      await expect(
        scaffoldClockifyAddon({ directory, runtime: "worker", features: "all" }),
      ).rejects.toMatchObject({ code: "EEXIST" });
      expect(await readdir(directory)).toEqual(["src"]);
      expect(await readdir(join(directory, "src"))).toEqual(["addon.ts"]);
      expect(await readFile(collision, "utf8")).toBe("owned by another writer");
    } finally {
      vi.mocked(open).mockImplementation(openFile);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("removes partial writes and preserves a concurrently replaced file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "clockify-partial-"));
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    const replaced = join(directory, "README.md");
    vi.mocked(open).mockImplementation(async (path, flags, mode) => {
      const handle = await fs.open(path, flags, mode);
      if (path === replaced || path === join(directory, "src/index.ts")) {
        const write = handle.writeFile.bind(handle);
        vi.spyOn(handle, "writeFile").mockImplementationOnce(async () => {
          await write("partial write");
          if (path === replaced) {
            await fs.unlink(replaced);
            await fs.writeFile(replaced, "replacement", { flag: "wx" });
          }
          throw new Error("interrupted write");
        });
      }
      return handle;
    });
    try {
      await expect(
        scaffoldClockifyAddon({ directory, runtime: "node", features: "minimal" }),
      ).rejects.toThrow("interrupted write");
      expect(await readdir(directory)).toEqual(["README.md"]);
      expect(await readFile(replaced, "utf8")).toBe("replacement");
    } finally {
      vi.mocked(open).mockImplementation(fs.open);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("refuses to overwrite a non-empty directory", async () => {
    const parent = await mkdtemp(join(tmpdir(), "clockify-addon-creator-"));
    try {
      await writeFile(join(parent, "existing.txt"), "keep");
      await expect(
        scaffoldClockifyAddon({ directory: parent, runtime: "node", features: "minimal" }),
      ).rejects.toThrow(/empty/i);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("validates programmatic options before touching the target", async () => {
    const parent = await mkdtemp(join(tmpdir(), "clockify-addon-creator-options-"));
    const directory = join(parent, "generated-addon");
    try {
      await expect(
        scaffoldClockifyAddon({ directory, runtime: "node", features: "minimal", sdkSpec: "" }),
      ).rejects.toThrow(/sdkSpec.*non-empty/i);
      await expect(readFile(join(directory, "package.json"), "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("keeps generated project names valid for package and Worker metadata", async () => {
    const parent = await mkdtemp(join(tmpdir(), "clockify-addon-creator-name-"));
    const directory = join(parent, `${"A".repeat(80)}.demo project`);
    try {
      await scaffoldClockifyAddon({ directory, runtime: "worker", features: "minimal" });
      const packageJson = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
      const wrangler = await readFile(join(directory, "wrangler.toml"), "utf8");
      expect(packageJson.name).toMatch(/^[a-z0-9][a-z0-9_-]{0,62}$/);
      expect(packageJson.name).not.toContain(".");
      expect(wrangler).toContain(`name = "${packageJson.name}"`);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("generates explicit Node port validation", async () => {
    const parent = await mkdtemp(join(tmpdir(), "clockify-addon-creator-port-"));
    const directory = join(parent, "node-addon");
    try {
      await scaffoldClockifyAddon({ directory, runtime: "node", features: "minimal" });
      const bootstrap = await readFile(join(directory, "src", "index.ts"), "utf8");
      expect(bootstrap).toContain("PORT must be an integer between 0 and 65535.");
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("keeps the minimal scaffold free of lifecycle and webhook routes", async () => {
    const parent = await mkdtemp(join(tmpdir(), "clockify-addon-creator-"));
    const directory = join(parent, "minimal-addon");
    try {
      await scaffoldClockifyAddon({ directory, runtime: "node", features: "minimal" });
      const source = await readFile(join(directory, "src", "addon.ts"), "utf8");
      const readme = await readFile(join(directory, "README.md"), "utf8");
      expect(source).not.toContain("ClockifyLifecycleEvent");
      expect(source).not.toContain("ClockifyWebhook");
      expect(source).toContain("ClockifyComponent");
      expect(source).not.toContain(".components([component])");
      expect(readme).toContain("/component");
      expect(readme).toContain("Lifecycle and webhook routes were not generated");
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it.each([
    ["default Node all-features", [], "node", "all"],
    ["separated Node minimal", ["--runtime", "node", "--features", "minimal"], "node", "minimal"],
    ["equals Worker all-features", ["--runtime=worker", "--features=all"], "worker", "all"],
    ["mixed Worker minimal", ["--runtime", "worker", "--features=minimal"], "worker", "minimal"],
  ] as const)(
    "generates the %s project through the real CLI",
    async (_label, flags, runtime, features) => {
      const parent = await mkdtemp(join(tmpdir(), "clockify-addon-cli-"));
      const directory = join(parent, "generated-addon");
      try {
        const result = await runCreator([directory, ...flags]);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(result.stdout).toContain(`Created Clockify add-on in ${directory}`);

        const packageJson = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
        const source = await readFile(join(directory, "src", "addon.ts"), "utf8");
        const bootstrap = await readFile(join(directory, "src", "index.ts"), "utf8");
        const readme = await readFile(join(directory, "README.md"), "utf8");
        expect(packageJson.scripts.start).toBe(
          runtime === "node" ? "node --import tsx src/index.ts" : "wrangler dev",
        );
        expect(bootstrap).toContain(
          `@apet97/clockify-addon-sdk/adapters/${runtime === "node" ? "node" : "fetch"}`,
        );
        expect(source).toContain("export function createAddon");
        expect(source.includes("ClockifyLifecycleEvent")).toBe(features === "all");
        expect(source.includes("ClockifyWebhook")).toBe(features === "all");
        expect(readme).toContain(runtime === "node" ? "npm start" : "wrangler dev");
        expect(readme).toContain(
          runtime === "node" ? "Node HTTP runtime entry point" : "Fetch/Worker runtime entry point",
        );
        if (features === "all") {
          for (const event of ["INSTALLED", "NEW_TIME_ENTRY", "DELETED"]) {
            expect(readme).toContain(event);
          }
          expect(readme).not.toContain("Lifecycle and webhook routes were not generated");
        } else {
          expect(readme).toContain("Lifecycle and webhook routes were not generated");
          for (const event of ["INSTALLED", "NEW_TIME_ENTRY", "DELETED"]) {
            expect(readme).not.toContain(event);
          }
        }
        expect(source).not.toMatch(/[ \t]+$/m);
        expect(bootstrap).not.toMatch(/[ \t]+$/m);
        expect(source).not.toContain("\n\n\n");
        expect(bootstrap).not.toContain("\n\n\n");
      } finally {
        await rm(parent, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ["unknown flag", ["--unknown"]],
    ["invalid runtime", ["--runtime=deno"]],
    ["invalid features", ["--features", "everything"]],
    ["missing runtime value", ["--runtime"]],
    ["missing features value", ["--features"]],
    ["invalid schema version", ["--schema-version", "1.7"]],
    ["invalid plan", ["--plan=trial"]],
    ["short key", ["--key=x"]],
    ["empty name", ["--name="]],
    ["extra positional", ["another-directory"]],
  ] as const)("rejects %s before creating project files", async (_label, invalidArgs) => {
    const parent = await mkdtemp(join(tmpdir(), "clockify-addon-cli-invalid-"));
    const directory = join(parent, "generated-addon");
    try {
      const result = await runCreator([directory, ...invalidArgs]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toMatch(/usage|unknown|runtime|features|positional/i);
      await expect(readFile(join(directory, "package.json"), "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("prints help without creating a project", async () => {
    const result = await runCreator(["--help"]);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdout).toContain("Usage: create-clockify-addon");
    expect(result.stdout).toContain("--runtime <node|worker>");
    expect(result.stdout).toContain("--features <all|minimal>");
  });

  it("keeps the packed scaffold gate executable across all four variants", async () => {
    const gate = await readFile(
      resolve(import.meta.dirname, "../../create-clockify-addon/scripts/verify-scaffolds.mjs"),
      "utf8",
    );
    for (const variant of ["node-minimal", "node-all", "worker-minimal", "worker-all"]) {
      expect(gate).toContain(variant);
    }
    expect(gate).toContain("validateClockifyManifest");
    expect(gate).toContain("/manifest");
    expect(gate).toContain("/component");
    expect(gate).toContain("/missing");
  });
});

const baseSpec = {
  specVersion: 2,
  key: "entry-audit",
  name: "Entry audit",
  runtime: "node",
  store: "sqlite",
} as const;

const custom = {
  initial: "idle",
  open: ["running"],
  moves: { idle: ["running"], running: ["idle"] },
  kinds: {
    run: {
      from: ["idle"],
      running: "running",
      succeeded: "idle",
      failed: "idle",
      interrupted: "idle",
    },
  },
};

const field = { id: "level", name: "Level", type: "NUMBER", value: 3 };
const settings = {
  tabs: [
    {
      id: "main",
      name: "Main",
      header: { title: "Setup" },
      groups: [
        { id: "defaults", title: "Defaults", header: { title: "Range" }, settings: [field] },
      ],
    },
  ],
};

describe("add-on spec v2", () => {
  const ajv = new Ajv({ strict: true, ownProperties: true }).compile(schema);
  function parity(value: unknown, expected?: boolean) {
    const valid = ajv(value);
    if (expected !== undefined) expect(valid, JSON.stringify(ajv.errors)).toBe(expected);
    if (valid) expect(() => validateSpec(value)).not.toThrow();
    else expect(() => validateSpec(value)).toThrow();
  }

  it("agrees with strict AJV on every closed object and permits arbitrary component options", () => {
    const nested = { actions: { save: { uses: ["workspaces.get"] } }, views: { recent: {} } };
    const complete = {
      ...baseSpec,
      ...nested,
      settings,
      components: {
        summary: {
          type: "widget",
          width: 30,
          height: 20,
          options: { columns: [{ title: "Custom" }] },
          ...nested,
        },
      },
      webhooks: { changed: { events: ["NEW_TIME_ENTRY", "TIME_ENTRY_UPDATED"] } },
      jobs: { run: { ...custom, oneOpenPerWorkspace: { job: "run" } } },
      projections: {
        entries: {
          source: "timeEntries",
          fields: ["projectId", "billable"],
          running: true,
          since: { days: 62 },
          changed: { uses: ["projects.get"] },
          reconciled: { uses: [] },
        },
      },
      lifecycle: { installed: {}, deleted: {}, statusChanged: {}, settingsUpdated: {} },
      migrations: [
        {
          version: 1,
          statements: [
            "SELECT 1",
            { sql: "SELECT ?", params: [null, "ok", 1] },
            { d1: "SELECT 2", sqlite: "SELECT 2", postgres: "SELECT 2" },
          ],
        },
      ],
    };
    for (const spec of [complete, { ...baseSpec, settings: { kind: "hosted", ...nested } }]) {
      parity(spec, true);
      function visit(value: unknown) {
        if (value === null || typeof value !== "object") return;
        if (Array.isArray(value)) return value.forEach(visit);
        Object.defineProperty(value, "unexpected", {
          value: 42,
          enumerable: true,
          configurable: true,
        });
        parity(spec, false);
        Reflect.deleteProperty(value, "unexpected");
        for (const [key, child] of Object.entries(value)) {
          for (const invalid of [null, 1.5, false, "", [], {}]) {
            Reflect.set(value, key, invalid);
            parity(spec);
          }
          Reflect.set(value, key, child);
          if (key !== "options") visit(child);
        }
      }
      visit(spec);
    }
  });

  it("describes every field that a user types in the editor schema", () => {
    const narrowing = new Set(["if", "then", "else"]);
    const missing: string[] = [];
    const visit = (node: unknown, path: string): void => {
      if (!node || typeof node !== "object") return;
      for (const [key, child] of Object.entries(node)) {
        if (narrowing.has(key)) continue;
        if (key !== "properties") visit(child, `${path}/${key}`);
        else
          for (const [field, value] of Object.entries(child as Record<string, object>)) {
            const at = `${path}/properties/${field}`;
            if (!(value as { description?: string }).description?.trim()) missing.push(at);
            visit(value, at);
          }
      }
    };
    visit(schema, "#");
    expect(missing).toEqual([]);
  });

  it("keeps scalar, union, array and conditional constraints in sync with the editor schema", () => {
    for (const version of schema.properties.schemaVersion.enum)
      parity({ ...baseSpec, schemaVersion: version }, true);
    for (const event of schema.definitions.event.enum)
      parity({ ...baseSpec, webhooks: { event: { events: event } } }, true);
    for (const type of schema.definitions.component.properties.type.enum) {
      parity({ ...baseSpec, components: { main: { type, width: 10 } } }, type === "widget");
      parity({ ...baseSpec, components: { main: { type, height: 2.1 } } }, false);
    }
    for (const [type, value] of Object.entries({
      CHECKBOX: true,
      NUMBER: 2,
      TXT: "ok",
      LINK: "https://example.org",
      DROPDOWN_SINGLE: "x",
      DROPDOWN_MULTIPLE: ["x"],
      USER_DROPDOWN_SINGLE: "u",
      USER_DROPDOWN_MULTIPLE: ["u"],
    })) {
      const setting = {
        ...field,
        type,
        value,
        ...(type.startsWith("DROPDOWN") && { allowedValues: ["x"] }),
      };
      const withField = (entry: unknown) => ({
        ...baseSpec,
        settings: { tabs: [{ id: "main", name: "Main", settings: [entry] }] },
      });
      parity(withField(setting), true);
      parity(withField({ ...setting, value: null }), false);
      const { allowedValues: _options, ...bare } = setting;
      parity(withField(bare), !type.startsWith("DROPDOWN"));
    }
    for (const patch of [
      { specVersion: 1 },
      { key: "x" },
      { name: " " },
      { name: "😀".repeat(51) },
      { minimalSubscriptionPlan: "TRIAL" },
      { scopes: ["READ", "READ"] },
      { migrations: [{ version: 0, statements: ["SELECT 1"] }] },
      { webhooks: { bad: { events: [] } } },
      { webhooks: { bad: { events: ["NEW_TAG", "NEW_TAG"] } } },
      { webhooks: { bad: { events: "UNKNOWN" } } },
      { settings: { kind: "managed", tabs: [] } },
      { settings: { kind: "hosted", tabs: [] } },
      { components: { "../escape": { type: "widget" } } },
      { jobs: { run: { initial: "idle" } } },
      { lifecycle: { deleted: { uses: [] } } },
      ...["a", "/", "//evil", "/bad?x", "/a/../b", "/a/%2E", "/a//b", "/a/"].map((path) => ({
        views: { v: { path } },
      })),
    ])
      parity({ ...baseSpec, ...patch }, false);
  });

  it("derives one sorted manifest from all handler groups and preserves SDK defaults", () => {
    const spec = {
      ...baseSpec,
      components: {
        entries: { type: "widget", actions: { reload: { uses: ["workspaces.get"] } } },
      },
      settings: { kind: "hosted", views: { recent: { uses: ["users.list"] } } },
      lifecycle: { statusChanged: { uses: ["timeEntries.listForUser"] }, deleted: {} },
      jobs: { run: { ...custom, uses: ["users.list"] } },
      webhooks: { change: { events: "NEW_TAG" } },
    };
    const { manifest } = compileSpec(spec);
    expect(manifest).toMatchObject({
      schemaVersion: "1.6",
      minimalSubscriptionPlan: "FREE",
      scopes: ["TIME_ENTRY_READ", "USER_READ", "WORKSPACE_READ"],
      components: [{ path: "/components/entries", label: spec.name }],
      webhooks: [{ path: "/webhooks/new-tag" }],
      settings: "/settings",
    });
    expect(manifest.lifecycle).toHaveLength(4);
    expect(compileSpec({ ...spec, scopes: [...manifest.scopes].reverse() }).manifest).toEqual(
      manifest,
    );
    expect(
      compileSpec({ ...baseSpec, settings }).manifest.settings.tabs[0].groups[0].settings[0]
        .accessLevel,
    ).toBe("ADMINS");
  });

  it("lets the SDK route two webhook handlers on one path and reads omitted fields as absent", () => {
    const { manifest, deliveries } = compileSpec({
      ...baseSpec,
      webhooks: {
        one: { events: "NEW_TAG", path: "/same" },
        two: { events: "NEW_TASK", path: "/same" },
      },
      jobs: { f: { kind: undefined } },
    });
    expect(manifest.webhooks.map(({ path }: { path: string }) => path)).toEqual(["/same", "/same"]);
    expect(deliveries.map(({ event }: { event: string }) => event)).toEqual([
      "NEW_TAG",
      "NEW_TASK",
    ]);
  });

  it.each([
    [{ actions: { bad: { uses: ["not.real"] } } }, "E_OPERATION_UNKNOWN", "not.real"],
    [
      { actions: { bad: { uses: ["webhooks.create"] } } },
      "E_OPERATION_UNREACHABLE",
      "webhooks.create",
    ],
    [
      { views: { bad: { uses: ["sharedReports.view"] } } },
      "E_OPERATION_UNVERIFIED",
      "sharedReports.view",
    ],
    [{ acceptUnverifiedOperations: ["workspaces.get"] }, "E_OPTIN_INVALID", "workspaces.get"],
    [
      { actions: { bad: { uses: ["auditLogReport.search"] } } },
      "E_AUDIT_BRIDGE",
      "auditLogReport.search",
    ],
    [{ lifecycle: { deleted: { uses: [] } } }, "E_HANDLER_DELETE_CLOCKIFY", "deleted.uses"],
    [
      { lifecycle: { installed: { uses: ["workspaces.get"] } } },
      "E_HANDLER_INSTALL_CLOCKIFY",
      'start it with "installed": { "start": "<job>" }',
    ],
    [{ lifecycle: { installed: { start: "absent" } } }, "E_JOB_STATES", "Unknown job absent"],
    [
      { lifecycle: { statusChanged: { start: "load" } }, jobs: { load: {} } },
      "E_SPEC_SCHEMA",
      "lifecycle.statusChanged.start",
    ],
    [{ settings: { kind: "hosted", url: "/bad" } }, "E_SPEC_SCHEMA", "$.settings.url"],
    [{ settings: { kind: "hosted", tabs: [] } }, "E_SPEC_SCHEMA", "$.settings.tabs"],
    [{ webhooks: { sync: { events: ["NEW_TAG", "DUMMY"] } } }, "E_WEBHOOK_EVENT_UNKNOWN", "DUMMY"],
    [
      { webhooks: { sync: { events: schema.definitions.event.enum.slice(0, 21) } } },
      "E_SPEC_SCHEMA",
      "At most 20",
    ],
    [{ webhooks: { sync: { events: ["NEW_TAG", "NEW_TAG"] } } }, "E_SPEC_SCHEMA", "unique"],
    [{ jobs: { run: { oneOpenPerWorkspace: true } } }, "E_SPEC_SCHEMA", "jobs.run"],
    [{ webhooks: { sync: { events: [] } } }, "E_SPEC_SCHEMA", "nonempty list"],
    [{ views: { dup: { path: "/healthz" } } }, "E_SPEC_SCHEMA", "GET /healthz"],
    [
      { actions: { dup: { path: "/lifecycle/deleted" } } },
      "E_SPEC_SCHEMA",
      "POST /lifecycle/deleted",
    ],
    [
      { components: { a: { type: "widget", actions: { b: {} } } }, actions: { b: {} } },
      "E_SPEC_SCHEMA",
      "POST /actions/b",
    ],
    [
      { jobs: { run: { ...custom, concurrency: "parallel", oneOpenPerWorkspace: true } } },
      "E_JOB_STATES",
      "run",
    ],
    [{ jobs: { run: { ...custom, initial: "bad" } } }, "E_JOB_STATES", "bad"],
    [
      { store: "memory", migrations: [{ version: 1, statements: ["SELECT 1"] }] },
      "E_JOBS_MEMORY",
      "migrations",
    ],
    [{ store: "d1" }, "E_STORE_RUNTIME", "node + d1"],
    [
      { scopes: [], actions: { reload: { uses: ["workspaces.get"] } } },
      "E_SCOPE_MISSING",
      "WORKSPACE_READ (workspaces.get)",
    ],
    [{ scopes: ["USER_WRITE"] }, "E_SCOPE_UNUSED", "USER_WRITE"],
    [{ actions: { d: {} } }, "E_SPEC_SCHEMA", "actions.d"],
    [{ components: { c: { type: "widget", views: { D: {} } } } }, "E_SPEC_SCHEMA", "views.D"],
    [
      {
        components: {
          c: { type: "widget", accessLevel: "ADMINS", actions: { b: { forOthers: "Meant." } } },
        },
      },
      "E_SPEC_SCHEMA",
      "c.actions.b.forOthers",
    ],
    [
      { jobs: { load: {} }, actions: { run: { start: "load", uses: ["users.list"] } } },
      "E_SPEC_SCHEMA",
      "actions.run.uses",
    ],
    [
      {
        actions: { run: { start: "load" } },
        jobs: {
          load: {
            initial: "idle",
            open: ["running"],
            moves: { idle: ["running"], running: ["done"], done: ["running"] },
            kinds: {
              repeat: {
                ...custom.kinds.run,
                from: ["done"],
                succeeded: "done",
                failed: "done",
                interrupted: "done",
              },
              begin: {
                ...custom.kinds.run,
                succeeded: "done",
                failed: "done",
                interrupted: "done",
              },
            },
          },
        },
      },
      "E_JOB_STATES",
      "Set jobs.load.kind to begin",
    ],
    [
      { jobs: { run: { ...custom, open: [], concurrency: "one-per-workspace" } } },
      "E_JOB_STATES",
      "Add running of kind run to open",
    ],
    [
      { store: "postgres", migrations: [{ version: 2147483648, statements: ["SELECT 1"] }] },
      "E_SPEC_SCHEMA",
      "2147483647",
    ],
  ] as const)("refuses %j with %s", (patch, code, item) => {
    expect(() => compileSpec({ ...baseSpec, ...patch })).toThrow(
      expect.objectContaining({ code, message: expect.stringContaining(item) }),
    );
  });
});

describe("spec project ownership", () => {
  async function fixture() {
    const directory = await mkdtemp(join(tmpdir(), "spec-creator-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    return { directory, at: (name: string) => join(directory, name) };
  }
  async function generatedPages(at: (name: string) => string) {
    await symlink(
      resolve(import.meta.dirname, "../../node_modules"),
      at("node_modules"),
      "junction",
    );
    return (await import(at("src/generated/pages.ts"))) as {
      assets: Record<string, { type: string; body: string }>;
      page(id: string): unknown;
    };
  }
  const project = {
    ...baseSpec,
    components: { audit: { type: "sidebar", uses: ["workspaces.get"] } },
    webhooks: {
      count: {
        events: ["NEW_TIME_ENTRY", "TIMER_STOPPED", "TIME_ENTRY_UPDATED", "TIME_ENTRY_SPLIT"],
      },
    },
    lifecycle: { installed: {}, deleted: {}, settingsUpdated: {}, statusChanged: {} },
    jobs: { backfill: { concurrency: "one-per-workspace" } },
    settings: { kind: "hosted", actions: { start: { start: "backfill" } } },
  } as const;
  const worker = { ...project, runtime: "worker", store: "d1" } as const;

  it(
    "runs the CLI in place, repairs drift and leaves handler bytes and timestamps alone",
    async () => {
      const { directory, at } = await fixture();
      const file = at("addon.spec.json");
      await writeFile(file, JSON.stringify(project));
      const generate = await runCreator(["--spec", file]);
      expect(generate.exitCode, generate.stderr).toBe(0);
      const handler = at("src/handlers/components.audit.ts");
      const generated = at("src/generated/addon.ts");
      const original = await readFile(generated, "utf8");
      const edited = "export default () => 9;\n";
      await writeFile(handler, edited);
      const before = await stat(handler);
      expect((await runCreator([directory, "--check"])).exitCode).toBe(0);
      await writeFile(generated, "drift");
      const drift = await runCreator(["--check", "--spec", file]);
      expect(drift.exitCode).toBe(1);
      expect(drift.stderr).toContain("E_GENERATED_DRIFT src/generated/addon.ts");
      expect(await readFile(generated, "utf8")).toBe("drift");
      for (const flags of [
        ["--spec", file],
        [directory, "--regenerate"],
        [directory, "--doctor"],
      ]) {
        const result = await runCreator(flags);
        expect(result.exitCode, result.stderr).toBe(0);
      }
      expect(await readFile(handler, "utf8")).toBe(edited);
      expect((await stat(handler)).mtimeMs).toBe(before.mtimeMs);
      expect(await readFile(generated, "utf8")).toBe(original);
      expect(await readFile(at("CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n");
      const { command } = JSON.parse(await readFile(at(".claude/settings.json"), "utf8")).hooks
        .Stop[0].hooks[0];
      const stop = async (verify: string) => {
        const project = await mkdtemp(join(tmpdir(), "stop-hook-"));
        onTestFinished(() => rm(project, { recursive: true, force: true }));
        await writeFile(
          join(project, "package.json"),
          JSON.stringify({ scripts: { format: "true", "verify:fast": verify, lint: "true" } }),
        );
        return spawnSync("sh", ["-c", command], { cwd: project, encoding: "utf8" });
      };
      expect(await stop("echo TS2322 in src/index.ts; exit 1")).toMatchObject({
        status: 2,
        stderr: expect.stringContaining("TS2322 in src/index.ts"),
      });
      expect((await stop("true")).status).toBe(0);
      const skill = await readFile(
        resolve(import.meta.dirname, "../../create-clockify-addon/skill/SKILL.md"),
        "utf8",
      );
      const copies = [
        ".claude/skills/build-clockify-addon/SKILL.md",
        ".agents/skills/build-clockify-addon/SKILL.md",
      ];
      for (const copy of copies) expect(await readFile(at(copy), "utf8")).toBe(skill);
      expect(await readFile(at("AGENTS.md"), "utf8")).toContain(copies[0]);
      // The instructions and the skill say how to finish: format, then verify.
      expect(await readFile(at("AGENTS.md"), "utf8")).toContain(
        "After each change, run npm run format, then npm run verify. The work is done only when npm run verify passes.",
      );
      expect(skill).toContain("The add-on is done only when `npm run verify` passes");
      expect(skill).toContain("6. Finish: run `npm run format`, then `npm run verify`.");
      await writeFile(at(copies[1]), "edited");
      const stale = await runCreator(["--check", "--spec", file]);
      expect(stale.stderr).toContain(`E_GENERATED_DRIFT ${copies[1]}`);
      expect((await runCreator([directory, "--regenerate"])).exitCode).toBe(0);
      expect(await readFile(at(copies[1]), "utf8")).toBe(skill);
      expect(JSON.parse(await readFile(file, "utf8")).$schema).toBe(
        "./node_modules/create-clockify-addon/addon.spec.schema.json",
      );
    },
    childProcessTimeoutMs,
  );

  it(
    "generates typed link page and submit handlers that build and survive regeneration",
    async () => {
      const { directory, at } = await fixture();
      const links = {
        decide: { title: "Decide", uses: ["workspaces.get"], submit: true },
        receipt: { path: "/links/receipt" },
      } as const;
      await generateFromSpec({ directory, spec: { ...project, links } });
      await symlink(
        resolve(import.meta.dirname, "../../node_modules"),
        at("node_modules"),
        "junction",
      );
      const tsc = resolve(import.meta.dirname, "../../node_modules/typescript/bin/tsc");
      // The second compile reuses the first one's build info and checks only the files that changed.
      const compile = () =>
        spawnSync(
          process.execPath,
          [
            tsc,
            "-p",
            directory,
            "--pretty",
            "false",
            "--incremental",
            "--tsBuildInfoFile",
            at(".tsbuildinfo"),
          ],
          { encoding: "utf8" },
        );
      const build = compile();
      expect(build.status, build.stdout).toBe(0);
      const kinds = {
        "components.audit": "ComponentHandler",
        "lifecycle.installed": "LifecycleHandler",
        "webhooks.count": "WebhookHandler",
        "links.decide": "LinkHandler",
      };
      const stubs = new Map<string, string>();
      for (const [id, type] of Object.entries(kinds)) {
        const file = at(`src/handlers/${id}.ts`);
        stubs.set(file, await readFile(file, "utf8"));
        await writeFile(
          file,
          `import type { ${type} } from "../generated/handlers.js";\nconst handler: ${type}<"${id}"> = () => ({ status: 200, foo: 1 });\nexport default handler;\n`,
        );
      }
      const untagged = compile();
      expect(untagged.status).not.toBe(0);
      for (const id of Object.keys(kinds))
        expect(untagged.stdout).toContain(`src/handlers/${id}.ts(2,`);
      for (const [file, text] of stubs) await writeFile(file, text);
      const { addon } = (await import(at("src/generated/addon.ts"))) as {
        addon: {
          compile(): Promise<{
            links: readonly {
              id: string;
              path: string;
              spec: { title?: string; scriptPath?: string; stylePath?: string; submit?: unknown };
            }[];
          }>;
        };
      };
      const plan = await addon.compile();
      expect(
        plan.links.map(({ id, path, spec }) => [
          id,
          path,
          spec.title,
          spec.scriptPath,
          spec.stylePath,
          typeof spec.submit,
        ]),
      ).toEqual([
        ["decide", "/links/decide", "Decide", "/assets/actions.js", "/assets/page.css", "function"],
        [
          "receipt",
          "/links/receipt",
          undefined,
          "/assets/actions.js",
          "/assets/page.css",
          "undefined",
        ],
      ]);
      const page = at("src/handlers/links.decide.ts");
      const receipt = at("src/handlers/links.receipt.ts");
      const edited = "export default () => 7;\n";
      await writeFile(page, edited);
      const saved = await readFile(receipt, "utf8");
      await generateFromSpec({ directory });
      expect(await readFile(page, "utf8")).toBe(edited);
      await generateFromSpec({ directory, spec: { ...project, links: { decide: links.decide } } });
      expect([await readFile(page, "utf8"), await readFile(receipt, "utf8")]).toEqual([
        edited,
        saved,
      ]);
      expect(await readFile(at("src/generated/addon.ts"), "utf8")).not.toContain("receipt");
      await expect(checkGeneratedAddon({ directory })).rejects.toMatchObject({
        code: "E_UNUSED_HANDLER",
        item: "src/handlers/links.receipt.ts",
      });
      for (const link of [{ expiresIn: 60 }, { submit: "yes" }, { oneTime: true }])
        expect(() => compileSpec({ ...project, links: { decide: link } }, { directory })).toThrow(
          expect.objectContaining({ code: "E_SPEC_SCHEMA" }),
        );
    },
    childProcessTimeoutMs,
  );

  it("uses an injected catalog and checks both orphan and missing handler files", async () => {
    const { directory, at } = await fixture();
    const operations = [
      {
        operation: "workspaces.get",
        service: "regular",
        path: "/workspaces/{workspaceId}",
        method: "GET",
        addonScope: { status: "documented", scope: "WORKSPACE_READ" },
      },
    ] as const;
    const result = await generateFromSpec({ directory, spec: project, operations });
    expect(result.scopes).toEqual(["WORKSPACE_READ"]);
    await expect(doctorAddonSpec({ spec: project, operations: [] })).rejects.toMatchObject({
      code: "E_OPERATION_UNKNOWN",
    });
    const name = "src/handlers/webhooks.count.ts";
    await unlink(at(name));
    for (const check of [doctorAddonSpec, checkGeneratedAddon])
      await expect(check({ directory })).rejects.toMatchObject({
        code: "E_MISSING_HANDLER",
        item: name,
      });
    await generateFromSpec({ directory });
    const saved = await readFile(at(name), "utf8");
    await generateFromSpec({ directory, spec: { ...project, webhooks: {} } });
    expect(await readFile(at(name), "utf8")).toBe(saved);
    for (const check of [doctorAddonSpec, checkGeneratedAddon])
      await expect(check({ directory })).rejects.toMatchObject({
        code: "E_UNUSED_HANDLER",
        item: name,
      });
  });

  it("writes a route test that parses for an admin-only view and an admin-only action", async () => {
    const { directory, at } = await fixture();
    await generateFromSpec({
      directory,
      spec: {
        ...project,
        components: {
          audit: {
            type: "sidebar",
            accessLevel: "ADMINS",
            uses: ["workspaces.get"],
            views: { rows: { uses: ["users.list"] } },
          },
        },
      },
    });
    const routes = (await readFile(at("tests/routes.test.ts"), "utf8")).replace(/\s+/g, " ");
    expect(routes).toContain('await twin.call("/views/rows", { role: "member" })');
    expect(routes).toContain(
      'await twin.call("/actions/start", { method: "POST", body: {}, role: "member", })',
    );
  });

  it("regenerates a different target and prunes obsolete generated files", async () => {
    const { directory, at } = await fixture();
    await generateFromSpec({ directory, spec: { ...project, settings } });
    const component = at("src/handlers/components.audit.ts");
    await writeFile(component, "user code");
    await generateFromSpec({ directory, spec: { ...project, runtime: "worker", store: "d1" } });
    expect(await readdir(at("src/generated"))).not.toContain("settings.ts");
    expect(await readFile(at("wrangler.toml"), "utf8")).toContain("[[d1_databases]]");
    expect(await readFile(at("src/index.ts"), "utf8")).toContain("/runtime/worker");
    await checkGeneratedAddon({ directory });
    await generateFromSpec({ directory, spec: project });
    expect(await readFile(component, "utf8")).toBe("user code");
    expect(await readdir(directory)).not.toContain("wrangler.toml");
    expect(JSON.parse(await readFile(at("package.json"), "utf8")).engines.node).toBe(">=24.15.0");
    await checkGeneratedAddon({ directory });
  });

  /** The creator of another version: this one, with a change to the files that it writes. */
  async function otherGenerator(change: (files: Record<string, string>) => void) {
    const source = "../../create-clockify-addon/src/project.mjs";
    vi.resetModules();
    vi.doMock(source, async (importOriginal) => {
      const original = await importOriginal<{ project(...args: unknown[]): object }>();
      const written = (...args: unknown[]) => {
        const files = { ...original.project(...args) } as Record<string, string>;
        change(files);
        return files;
      };
      return { ...original, project: written };
    });
    onTestFinished(() => {
      vi.doUnmock(source);
      vi.resetModules();
    });
    return (await import("../../create-clockify-addon/src/spec.mjs")) as {
      generateFromSpec: typeof generateFromSpec;
    };
  }
  /** Files that the generator writes once, a handler stub among them. */
  const writtenOnce = [
    "AGENTS.md",
    "eslint.config.mjs",
    "llms.txt",
    "src/handlers/components.audit.ts",
    "src/index.ts",
    "tests/addon.e2e.test.ts",
    "tests/twin.ts",
    "tsconfig.json",
  ];
  /** An older generator, whose text of each such file, a script and two dependencies differ. */
  function olderFiles(files: Record<string, string>) {
    for (const name of writtenOnce)
      files[name] = name.endsWith(".json")
        ? files[name]!.replace("ES2025", "ES2021")
        : name.endsWith("s") // .ts and .mjs
          ? `${files[name]}\nexport const older = {written: "by an older generator", list: [1, 2]};\n`
          : `${files[name]}\nolder line\n`;
    const pkg = JSON.parse(files["package.json"]!);
    pkg.scripts.dev = "tsx --watch --test tests/addon.e2e.test.ts";
    pkg.devDependencies.tsx = "^4.0.0";
    pkg.dependencies.dropped = "^1.0.0";
    files["package.json"] = JSON.stringify(pkg);
  }
  const olderEntries = [
    "package.json script dev",
    "package.json devDependency tsx",
    "package.json dependency dropped",
  ];
  async function contents(at: (name: string) => string, names: readonly string[]) {
    return Object.fromEntries(
      await Promise.all(names.map(async (name) => [name, await readFile(at(name), "utf8")])),
    ) as Record<string, string>;
  }

  it(
    "fails the check on files that an older generator wrote, and regenerates them",
    async () => {
      const older = await fixture();
      const current = await fixture();
      const generator = await otherGenerator(olderFiles);
      await generator.generateFromSpec({ directory: older.directory, spec: project });
      await generateFromSpec({ directory: current.directory, spec: project });
      const names = [...writtenOnce, "package.json"];
      const failed = await runCreator([older.directory, "--check"]);
      expect(failed.exitCode).toBe(1);
      expect(failed.stderr).toContain("E_GENERATED_DRIFT");
      expect(failed.stderr).toContain("npm run regenerate");
      for (const name of [...writtenOnce, ...olderEntries]) expect(failed.stderr).toContain(name);

      const repaired = await runCreator([older.directory, "--regenerate"]);
      expect(repaired.exitCode, repaired.stderr).toBe(0);
      expect(repaired.stdout).not.toContain("kept");
      expect(await contents(older.at, names)).toEqual(await contents(current.at, names));
      const checked = await runCreator([older.directory, "--check"]);
      expect(checked.exitCode, checked.stderr).toBe(0);
    },
    childProcessTimeoutMs,
  );

  it(
    "keeps what a person edited, and says once that the generator now writes it differently",
    async () => {
      const { directory, at } = await fixture();
      const generator = await otherGenerator(olderFiles);
      await generator.generateFromSpec({ directory, spec: project });
      // One changed comment is an edit too.
      const edited = ["src/handlers/components.audit.ts", "tests/addon.e2e.test.ts"];
      for (const name of edited)
        await writeFile(at(name), `// my note\n${await readFile(at(name), "utf8")}`);
      const mine = await contents(at, edited);
      const pkg = JSON.parse(await readFile(at("package.json"), "utf8"));
      pkg.scripts.dev = "node my-dev.js";
      delete pkg.devDependencies.tsx;
      await writeFile(at("package.json"), JSON.stringify(pkg));

      const failed = await runCreator([directory, "--check"]);
      expect(failed.stderr).toContain("tests/twin.ts");
      for (const name of [...edited, "script dev", "devDependency tsx"])
        expect(failed.stderr).not.toContain(name);

      const first = await runCreator([directory, "--regenerate"]);
      expect(first.exitCode, first.stderr).toBe(0);
      expect(first.stdout).toMatch(/^kept tests\/addon\.e2e\.test\.ts: .*newer/m);
      expect(first.stdout).toMatch(
        /^kept package\.json script dev: .*node --import tsx --watch --test/m,
      );
      // A written handler is the project's own code: its stub is of no use any more.
      expect(first.stdout.match(/^kept /gm)).toHaveLength(2);
      const second = await runCreator([directory, "--regenerate"]);
      expect(second.stdout).not.toContain("kept");
      expect(await contents(at, edited)).toEqual(mine);
      const result = JSON.parse(await readFile(at("package.json"), "utf8"));
      expect(result.scripts.dev).toBe("node my-dev.js");
      expect(result.devDependencies).not.toHaveProperty("tsx");
      const checked = await runCreator([directory, "--check"]);
      expect(checked.exitCode, checked.stderr).toBe(0);
    },
    childProcessTimeoutMs,
  );

  it.each([
    { singleQuote: true, semi: false, printWidth: 40, trailingComma: "none" },
    { useTabs: true, printWidth: 160, bracketSpacing: false, quoteProps: "consistent" },
    { objectWrap: "collapse", arrowParens: "avoid", proseWrap: "always", endOfLine: "crlf" },
  ] as const)(
    "does not take the Prettier format %j for an edit",
    async (style) => {
      const { format } = await import("prettier");
      const older = await fixture();
      const current = await fixture();
      const generator = await otherGenerator(olderFiles);
      await generator.generateFromSpec({ directory: older.directory, spec: project });
      await generateFromSpec({ directory: current.directory, spec: project });
      const reformat = async (at: (name: string) => string) => {
        const generated = (await readdir(at("src/generated"))).map(
          (name) => `src/generated/${name}`,
        );
        const names = [...writtenOnce, ...generated, "manifest.json"];
        for (const name of names) {
          const text = await readFile(at(name), "utf8");
          const styled = name.endsWith(".txt")
            ? text.replaceAll("\n", "\r\n")
            : await format(text, { filepath: name, ...style });
          await writeFile(at(name), styled);
        }
        return names;
      };
      const names = await reformat(current.at);
      const styled = await contents(current.at, names);
      await checkGeneratedAddon({ directory: current.directory });
      await generateFromSpec({ directory: current.directory });
      expect(await contents(current.at, names)).toEqual(styled);

      await reformat(older.at);
      await expect(checkGeneratedAddon({ directory: older.directory })).rejects.toMatchObject({
        code: "E_GENERATED_DRIFT",
        item: expect.stringContaining("tests/twin.ts"),
      });
      expect((await generateFromSpec({ directory: older.directory })).kept).toEqual([]);
      for (const name of writtenOnce)
        expect(await readFile(older.at(name), "utf8"), name).not.toMatch(/older|ES2021/);
    },
    childProcessTimeoutMs,
  );

  it("asks for one regeneration when package.json does not record the generated files", async () => {
    const { directory, at } = await fixture();
    await generateFromSpec({ directory, spec: project });
    const pkg = JSON.parse(await readFile(at("package.json"), "utf8"));
    const { runtime, store, name } = pkg.clockifyAddon;
    // The marker before the generator recorded what it wrote: it listed the package.json keys only.
    const generated = { scripts: Object.keys(pkg.scripts) };
    pkg.clockifyAddon = { runtime, store, once: false, name, generated };
    delete pkg.scripts.studio;
    await writeFile(at("package.json"), JSON.stringify(pkg));
    await writeFile(at("tests/twin.ts"), "export const unknown = 1;\n");
    await expect(checkGeneratedAddon({ directory })).rejects.toMatchObject({
      code: "E_GENERATED_DRIFT",
      item: expect.stringContaining("package.json clockifyAddon.generated"),
    });
    const { kept } = await generateFromSpec({ directory });
    expect(kept.map(({ item }) => item)).toEqual(["package.json script studio", "tests/twin.ts"]);
    for (const { message } of kept) expect(message).toContain("no record");
    expect(await readFile(at("tests/twin.ts"), "utf8")).toBe("export const unknown = 1;\n");
    expect(JSON.parse(await readFile(at("package.json"), "utf8")).scripts).not.toHaveProperty(
      "studio",
    );
    await checkGeneratedAddon({ directory });
    // Nobody knows who wrote these, so each regeneration says it again.
    expect((await generateFromSpec({ directory })).kept).toEqual(kept);
  });

  it("knows the text of an older generator again after the edit is undone", async () => {
    const { directory, at } = await fixture();
    const generator = await otherGenerator(olderFiles);
    await generator.generateFromSpec({ directory, spec: project });
    const older = await contents(at, ["tests/twin.ts", "package.json"]);
    const pkg = async () => JSON.parse(await readFile(at("package.json"), "utf8"));
    const edited = await pkg();
    edited.scripts.dev = "node my-dev.js";
    await writeFile(at("package.json"), JSON.stringify(edited));
    await writeFile(at("tests/twin.ts"), `// my note\n${older["tests/twin.ts"]}`);
    const { kept } = await generateFromSpec({ directory });
    expect(kept.map(({ item }) => item)).toEqual(["package.json script dev", "tests/twin.ts"]);
    expect((await generateFromSpec({ directory })).kept).toEqual([]);

    const undone = await pkg();
    undone.scripts.dev = JSON.parse(older["package.json"]!).scripts.dev;
    await writeFile(at("package.json"), JSON.stringify(undone));
    await writeFile(at("tests/twin.ts"), older["tests/twin.ts"]!);
    await expect(checkGeneratedAddon({ directory })).rejects.toMatchObject({
      code: "E_GENERATED_DRIFT",
      item: "tests/twin.ts, package.json script dev",
    });
    expect((await generateFromSpec({ directory })).kept).toEqual([]);
    expect(await readFile(at("tests/twin.ts"), "utf8")).not.toContain("older");
    expect((await pkg()).scripts.dev).toContain("node --import tsx");
    await checkGeneratedAddon({ directory });
  });

  it("deletes a file that the generator no longer writes, unless a person edited it", async () => {
    const { directory, at } = await fixture();
    const generator = await otherGenerator((files) => {
      files["tests/gone.test.ts"] = "export const gone = 1;\n";
      files["tests/mine.test.ts"] = "export const mine = 1;\n";
      const pkg = JSON.parse(files["package.json"]!);
      pkg.scripts.gone = "node gone.js";
      files["package.json"] = JSON.stringify(pkg);
    });
    await generator.generateFromSpec({ directory, spec: project });
    await writeFile(at("tests/mine.test.ts"), "export const mine = 2;\n");
    const pkg = JSON.parse(await readFile(at("package.json"), "utf8"));
    pkg.scripts.gone = "node mine.js";
    // A record is project content. It cannot name a file outside the project.
    const outside = `${directory}-outside.txt`;
    onTestFinished(() => rm(outside, { force: true }));
    await writeFile(outside, "outside\n");
    pkg.clockifyAddon.generated.files[`../${basename(outside)}`] = digest("outside\n");
    await writeFile(at("package.json"), JSON.stringify(pkg));
    await expect(checkGeneratedAddon({ directory })).rejects.toMatchObject({
      code: "E_GENERATED_DRIFT",
      item: "tests/gone.test.ts",
    });

    const { kept } = await generateFromSpec({ directory });
    expect(kept.map(({ item }) => item)).toEqual([
      "package.json script gone",
      "tests/mine.test.ts",
    ]);
    for (const { message } of kept) expect(message).toContain("no longer writes it");
    const tests = await readdir(at("tests"));
    expect(tests).not.toContain("gone.test.ts");
    expect(tests).toContain("mine.test.ts");
    expect(await readFile(outside, "utf8")).toBe("outside\n");
    expect(JSON.parse(await readFile(at("package.json"), "utf8")).scripts.gone).toBe(
      "node mine.js",
    );
    await checkGeneratedAddon({ directory });
    expect((await generateFromSpec({ directory })).kept).toEqual([]);

    // Without the edit it is the generator's text again.
    await writeFile(at("tests/mine.test.ts"), "export const mine = 1;\n");
    await expect(checkGeneratedAddon({ directory })).rejects.toMatchObject({
      item: "tests/mine.test.ts",
    });
    await generateFromSpec({ directory });
    expect(await readdir(at("tests"))).not.toContain("mine.test.ts");
  });

  it.each([
    ["wrangler.toml", worker, project],
    ["src/index.ts", project, worker],
  ] as const)("refuses to switch the target over an edited %s", async (name, from, to) => {
    const { directory, at } = await fixture();
    await generateFromSpec({ directory, spec: from });
    const edited = `${await readFile(at(name), "utf8")}\n${name.endsWith("ts") ? "//" : "#"} mine\n`;
    await writeFile(at(name), edited);
    const before = await contents(at, ["package.json", "tsconfig.json", "addon.spec.json"]);
    await expect(generateFromSpec({ directory, spec: to })).rejects.toMatchObject({
      code: "E_SPEC_TARGET",
      item: name,
      reason: expect.stringContaining(`You changed ${name}.`),
    });
    expect(await readFile(at(name), "utf8")).toBe(edited);
    expect(await contents(at, Object.keys(before))).toEqual(before);
    await unlink(at(name));
    await generateFromSpec({ directory, spec: to });
    await checkGeneratedAddon({ directory });
  });

  it("fails the check once on a file that the record lacks", async () => {
    const { directory, at } = await fixture();
    await generateFromSpec({ directory, spec: project });
    const pkg = JSON.parse(await readFile(at("package.json"), "utf8"));
    delete pkg.clockifyAddon.generated.files["tests/twin.ts"];
    await writeFile(at("package.json"), JSON.stringify(pkg));
    await writeFile(at("tests/twin.ts"), "export const unknown = 1;\n");
    await expect(checkGeneratedAddon({ directory })).rejects.toMatchObject({
      code: "E_GENERATED_DRIFT",
      item: "tests/twin.ts",
    });
    const { kept } = await generateFromSpec({ directory });
    expect(kept).toEqual([
      { item: "tests/twin.ts", message: expect.stringContaining("no record") },
    ]);
    expect(await readFile(at("tests/twin.ts"), "utf8")).toBe("export const unknown = 1;\n");
    await checkGeneratedAddon({ directory });
  });

  it("takes reformatted generated files without a package.json for its own", async () => {
    const { format } = await import("prettier");
    const { directory, at } = await fixture();
    await generateFromSpec({ directory, spec: project });
    await unlink(at("package.json"));
    for (const name of ["src/index.ts", "src/generated/addon.ts", "eslint.config.mjs"])
      await writeFile(
        at(name),
        await format(await readFile(at(name), "utf8"), {
          filepath: name,
          singleQuote: true,
          useTabs: true,
        }),
      );
    await generateFromSpec({ directory });
    await checkGeneratedAddon({ directory });
  });

  it("fails the check on an ignore file that lacks a line of a newer generator", async () => {
    const { directory, at } = await fixture();
    const lines = { ".gitignore": "coverage/\n", ".prettierignore": "package-lock.json\n" };
    const generator = await otherGenerator((files) => {
      for (const [name, line] of Object.entries(lines))
        files[name] = files[name]!.replace(line, "");
    });
    await generator.generateFromSpec({ directory, spec: project });
    // A person removed this line. The record has it, so it is not news.
    const ignore = await readFile(at(".gitignore"), "utf8");
    await writeFile(at(".gitignore"), ignore.replace("dist/\n", "").replaceAll("\n", "\r\n"));
    await expect(checkGeneratedAddon({ directory })).rejects.toMatchObject({
      code: "E_GENERATED_DRIFT",
      item: ".gitignore line coverage/, .prettierignore line package-lock.json",
    });
    await generateFromSpec({ directory });
    for (const [name, line] of Object.entries(lines))
      expect(await readFile(at(name), "utf8")).toContain(line);
    expect((await readFile(at(".gitignore"), "utf8")).match(/node_modules/g)).toHaveLength(1);
    await checkGeneratedAddon({ directory });
  });

  it("still knows an old file after the spec stops producing it and produces it again", async () => {
    const { directory, at } = await fixture();
    const generator = await otherGenerator((files) => {
      olderFiles(files);
      if (files["tests/routes.test.ts"]) files["tests/routes.test.ts"] += "\n// older\n";
    });
    await generator.generateFromSpec({ directory, spec: project });
    await writeFile(at("tests/twin.ts"), "export const mine = 1;\n");
    const { components: _, webhooks: __, settings: ___, jobs: ____, ...plain } = project;
    const { kept } = await generateFromSpec({ directory, spec: plain });
    expect(kept.map(({ item }) => item)).toEqual(["tests/twin.ts"]);
    expect(await readdir(at("tests"))).not.toContain("routes.test.ts");

    // The unused handler stub stayed. It is still the older generator's.
    const again = await generateFromSpec({ directory, spec: project });
    expect(again.kept.map(({ item }) => item)).toEqual(["tests/twin.ts"]);
    expect(again.kept[0]!.message).toContain("you changed it");
    expect(await readFile(at("tests/twin.ts"), "utf8")).toBe("export const mine = 1;\n");
    for (const name of ["src/handlers/components.audit.ts", "tests/routes.test.ts"])
      expect(await readFile(at(name), "utf8"), name).not.toContain("older");
    await checkGeneratedAddon({ directory });
  });

  /** Takes the record out of package.json, as a project from before the record has it. */
  async function forgetRecord(at: (name: string) => string) {
    const pkg = JSON.parse(await readFile(at("package.json"), "utf8"));
    delete pkg.clockifyAddon.generated;
    await writeFile(at("package.json"), JSON.stringify(pkg));
  }
  it.each([
    ["worker to node", worker, project],
    ["node to worker", project, worker],
    ["sqlite to postgres", project, { ...project, store: "postgres" }],
  ] as const)(
    "switches an untouched project without a record from %s",
    async (_, from, to) => {
      const { directory, at } = await fixture();
      const current = await fixture();
      await generateFromSpec({ directory, spec: from });
      await generateFromSpec({ directory: current.directory, spec: to });
      await forgetRecord(at);
      expect((await generateFromSpec({ directory, spec: to })).kept).toEqual([]);
      await checkGeneratedAddon({ directory });
      expect((await readdir(directory)).sort()).toEqual((await readdir(current.directory)).sort());
      const names = ["src/index.ts", "tsconfig.json", "AGENTS.md"];
      expect(await contents(at, names)).toEqual(await contents(current.at, names));
      const pkg = async (file: string) => JSON.parse(await readFile(file, "utf8"));
      expect(await pkg(at("package.json"))).toEqual(await pkg(current.at("package.json")));
    },
    childProcessTimeoutMs,
  );

  it("says that it does not know who wrote a file when it refuses to switch a project without a record", async () => {
    const { directory, at } = await fixture();
    const generator = await otherGenerator(olderFiles);
    await generator.generateFromSpec({ directory, spec: worker });
    await forgetRecord(at);
    const refused = async () => {
      const error = await generateFromSpec({ directory, spec: project }).then(
        () => undefined,
        (reason: { code: string; item: string; reason: string }) => reason,
      );
      expect(error).toMatchObject({ code: "E_SPEC_TARGET" });
      // It names all files at once, and does not claim an edit that nobody made.
      expect(error!.item.split(", ").sort()).toEqual([
        "AGENTS.md",
        "llms.txt",
        "src/index.ts",
        "tests/addon.e2e.test.ts",
        "tests/twin.ts",
        "tsconfig.json",
      ]);
      expect(error!.reason).toContain("no record of whether you changed ");
      expect(error!.reason).toContain("Move them away, regenerate");
      expect(error!.reason).not.toContain("You changed");
      return error!.item.split(", ");
    };
    await refused();
    // A regeneration for the old target does not turn an unknown author into a person.
    await generateFromSpec({ directory });
    for (const name of await refused()) await unlink(at(name));
    await generateFromSpec({ directory, spec: project });
    expect(await readFile(at("src/index.ts"), "utf8")).toContain("/runtime/node");
    expect(await readdir(directory)).not.toContain("wrangler.toml");
    await checkGeneratedAddon({ directory });
  });

  it("keeps user dependencies and only installs a hash implementation for once mode", async () => {
    const { directory, at } = await fixture();
    const spec = { ...project, webhooks: { count: { events: "NEW_TAG", mode: "once" } } };
    await generateFromSpec({ directory, spec });
    const pkg = at("package.json");
    const read = async () => JSON.parse(await readFile(pkg, "utf8"));
    const current = await read();
    expect(current.dependencies["@noble/hashes"]).toBeTruthy();
    current.dependencies.custom = "file:./custom";
    current.scripts.start = "node custom.js";
    await writeFile(pkg, JSON.stringify(current));
    await generateFromSpec({ directory, spec: project });
    const updated = await read();
    expect(updated.dependencies).not.toHaveProperty("@noble/hashes");
    expect(updated.dependencies.custom).toBe("file:./custom");
    expect(updated.scripts.start).toBe("node custom.js");
    await checkGeneratedAddon({ directory });
  });

  it("keeps generated keys out of package.json after the user removes them", async () => {
    const { directory, at } = await fixture();
    await generateFromSpec({ directory, spec: project });
    const pkg = at("package.json");
    const read = async () => JSON.parse(await readFile(pkg, "utf8"));
    const client = "@apet97/clockify115-sdk";
    const kit = "@apet97/clockify115-testkit";
    const edited = await read();
    edited.peerDependencies = {
      [client]: edited.dependencies[client],
      [kit]: edited.devDependencies[kit],
    };
    delete edited.dependencies[client];
    delete edited.devDependencies[kit];
    delete edited.scripts.studio;
    const regenerated = async (record: unknown) => {
      await writeFile(pkg, JSON.stringify({ ...edited, clockifyAddon: record }));
      await generateFromSpec({ directory });
      const result = await read();
      expect(result.dependencies).not.toHaveProperty(client);
      expect(result.devDependencies).not.toHaveProperty(kit);
      expect(result.peerDependencies).toEqual(edited.peerDependencies);
      return result;
    };
    expect((await regenerated(edited.clockifyAddon)).scripts).not.toHaveProperty("studio");
    const { generated, ...unrecorded } = edited.clockifyAddon;
    expect((await regenerated(unrecorded)).scripts).not.toHaveProperty("studio");
    const { studio: _, ...scripts } = generated.scripts;
    const added = await regenerated({ ...unrecorded, generated: { ...generated, scripts } });
    expect(added.scripts.studio).toBe("create-clockify-addon --studio");
    expect(added.clockifyAddon.generated).toEqual(generated);
    await checkGeneratedAddon({ directory });
  });

  it(
    "fails the check on a changed verify script or a missing Stop hook, and regenerates them beside the project's own entries",
    async () => {
      const { directory, at } = await fixture();
      await generateFromSpec({ directory, spec: project });
      const files = ["package.json", ".claude/settings.json", ".gitignore"].map(at);
      const [pkg, settings, ignore] = files as [string, string, string];
      const json = async (file: string) => JSON.parse(await readFile(file, "utf8"));
      const generated = { pkg: await json(pkg), settings: await json(settings) };
      const ignored = await readFile(ignore, "utf8");
      // The project's own entries: a script of its own, a start command, test flags, a Claude permission and an ignored folder.
      const own = {
        report: "node report.js",
        start: "node custom.js",
        test: "node --import tsx --test --test-concurrency=1 tests/*.test.ts",
      };
      const permissions = { allow: ["Bash(npm test)"] };
      await writeFile(
        pkg,
        JSON.stringify({ ...generated.pkg, scripts: { ...generated.pkg.scripts, ...own } }),
      );
      await writeFile(settings, JSON.stringify({ ...generated.settings, permissions }));
      await writeFile(ignore, "reports/\n" + ignored.replace("node_modules/\n", ""));
      await checkGeneratedAddon({ directory });

      // A verify script that skips its checks, a lint script that cannot fail, and no Stop hook.
      const weakened = { verify: "npm run verify:fast", lint: "true" };
      await writeFile(
        pkg,
        JSON.stringify({
          ...generated.pkg,
          scripts: { ...generated.pkg.scripts, ...own, ...weakened },
        }),
      );
      await writeFile(settings, JSON.stringify({ permissions }));
      const failed = await runCreator([directory, "--check"]);
      expect(failed.exitCode).toBe(1);
      expect(failed.stderr).toContain("E_GENERATED_DRIFT");
      for (const item of [
        "package.json script verify",
        "package.json script lint",
        ".claude/settings.json Stop hook",
        "create-clockify-addon --regenerate",
      ])
        expect(failed.stderr).toContain(item);
      for (const name of Object.keys(own)) expect(failed.stderr).not.toContain(`script ${name}`);

      expect((await runCreator([directory, "--regenerate"])).exitCode).toBe(0);
      const checked = await runCreator([directory, "--check"]);
      expect(checked.exitCode, checked.stderr).toBe(0);
      expect((await json(pkg)).scripts).toEqual({ ...generated.pkg.scripts, ...own });
      expect(await json(settings)).toEqual({ ...generated.settings, permissions });
      expect((await readFile(ignore, "utf8")).split("\n").sort()).toEqual(
        ["reports/", ...ignored.split("\n")].sort(),
      );
    },
    childProcessTimeoutMs,
  );

  it("refuses invalid inputs and foreign targets before changing any files", async () => {
    const { directory, at } = await fixture();
    const external = at("spec.json");
    await writeFile(external, JSON.stringify({ ...project, unexpected: true }));
    const result = await runCreator([at("never"), "--spec", external]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("E_SPEC_SCHEMA $.unexpected");
    await expect(generateFromSpec({ directory, spec: project })).rejects.toMatchObject({
      code: "E_SPEC_TARGET",
    });
    for (const flags of [
      ["--runtime", "node"],
      ["--check", "--regenerate"],
      ["--doctor", "--check"],
    ])
      expect((await runCreator([at("never"), "--spec", external, ...flags])).exitCode).toBe(1);
    expect(await readdir(directory)).toEqual(["spec.json"]);
  });

  it("names the files it does not own when it refuses a target", async () => {
    const { directory, at } = await fixture();
    await writeFile(at("notes.txt"), "mine");
    await expect(generateFromSpec({ directory, spec: project })).rejects.toMatchObject({
      code: "E_SPEC_TARGET",
      item: directory,
      reason: "Choose an empty directory or an existing spec project, or move notes.txt.",
    });
    await unlink(at("notes.txt"));
    const references = ".claude/skills/build-clockify-addon/references/";
    await mkdir(at(references), { recursive: true });
    const names = ["g", "f", "e", "d", "c", "b", "a"].map((name) => references + name + ".md");
    for (const name of names) await writeFile(at(name), name);
    const listed = names.slice(2).reverse().join(", ");
    await expect(generateFromSpec({ directory, spec: project })).rejects.toThrow(
      `or move ${listed} and 2 more.`,
    );
    expect(await readdir(directory)).toEqual([".claude"]);
  });

  it("rejects redirected handler directories before touching generated files", async () => {
    const { directory, at } = await fixture();
    await generateFromSpec({ directory, spec: project });
    await rename(at("src/handlers"), at("saved"));
    await symlink(at("saved"), at("src/handlers"), "junction");
    const spec = { ...project, actions: { extra: {} } };
    for (const run of [generateFromSpec, checkGeneratedAddon, doctorAddonSpec])
      await expect(run({ directory, spec })).rejects.toMatchObject({
        code: "E_SPEC_TARGET",
      });
    expect(await readdir(at("saved"))).not.toContain("actions.extra.ts");
    expect(JSON.parse(await readFile(at("addon.spec.json"), "utf8")).actions).toBeUndefined();
  });

  it("refuses a foreign marker, an unread spec and spec files inside the target", async () => {
    const { directory, at } = await fixture();
    await mkdir(at("src/generated"), { recursive: true });
    await writeFile(at("package.json"), JSON.stringify({ name: "other", clockifyAddon: true }));
    await writeFile(at("src/generated/demo.ts"), "export const mine = 1;\n");
    await expect(generateFromSpec({ directory, spec: project })).rejects.toMatchObject({
      code: "E_SPEC_TARGET",
      item: "package.json",
    });
    expect(await readFile(at("src/generated/demo.ts"), "utf8")).toBe("export const mine = 1;\n");
    const marker = { runtime: "node", store: "sqlite", once: false, name: "other" };
    await writeFile(at("package.json"), JSON.stringify({ name: "other", clockifyAddon: marker }));
    await expect(generateFromSpec({ directory, spec: project })).rejects.toMatchObject({
      code: "E_SPEC_TARGET",
      item: at("addon.spec.json"),
    });
    expect(await readFile(at("src/generated/demo.ts"), "utf8")).toBe("export const mine = 1;\n");
    const unread = await fixture();
    await writeFile(unread.at("addon.spec.json"), JSON.stringify({ ...project, key: "original" }));
    await expect(
      generateFromSpec({ directory: unread.directory, spec: project }),
    ).rejects.toMatchObject({ code: "E_SPEC_TARGET" });
    expect(JSON.parse(await readFile(unread.at("addon.spec.json"), "utf8")).key).toBe("original");
    for (const name of ["manifest.json", "spec.json"]) {
      const inside = await fixture();
      await writeFile(inside.at(name), JSON.stringify(project));
      expect((await runCreator(["--spec", inside.at(name)])).stderr).toContain("E_SPEC_TARGET");
      expect(await readdir(inside.directory)).toEqual([name]);
    }
    const twice = await runCreator([at("never"), "--spec", "a.json", "--spec", "b.json"]);
    expect([twice.exitCode, twice.stderr.includes("one spec file")]).toEqual([1, true]);
  });

  it("finishes an interrupted target switch on retry", async () => {
    const { directory, at } = await fixture();
    await generateFromSpec({ directory, spec: project });
    const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (String(to).endsWith("/src/index.ts"))
        throw Object.assign(new Error("EIO"), { code: "EIO" });
      return fs.rename(from, to);
    });
    await expect(generateFromSpec({ directory, spec: worker })).rejects.toThrow("EIO");
    vi.mocked(rename).mockImplementation(fs.rename);
    const marker = async () => JSON.parse(await readFile(at("package.json"), "utf8")).clockifyAddon;
    expect(await marker()).toMatchObject({ runtime: "node", store: "sqlite" });
    await generateFromSpec({ directory, spec: worker });
    expect(await readFile(at("src/index.ts"), "utf8")).toContain("/runtime/worker");
    expect(await marker()).toMatchObject({ runtime: "worker", store: "d1" });
    await checkGeneratedAddon({ directory });
  });

  it("generates job starts and reports the handler file when start is added or removed", async () => {
    const { directory, at } = await fixture();
    const plain = { ...project, settings: { kind: "hosted", actions: { start: {} } } } as const;
    await generateFromSpec({ directory, spec: plain });
    const stub = at("src/handlers/settings.actions.start.ts");
    expect(await readFile(stub, "utf8")).toContain("ok: true");
    await generateFromSpec({ directory, spec: project });
    expect(await readFile(at("src/generated/addon.ts"), "utf8")).toContain(
      'handler: startJob("backfill")',
    );
    await expect(checkGeneratedAddon({ directory })).rejects.toMatchObject({
      code: "E_UNUSED_HANDLER",
      item: "src/handlers/settings.actions.start.ts",
    });
    await unlink(stub);
    await checkGeneratedAddon({ directory });
    await generateFromSpec({ directory, spec: plain });
    expect(await readFile(stub, "utf8")).toContain("ok: true");
    await checkGeneratedAddon({ directory });
  });

  it(
    "checks readiness without a build and names each failure and why the runtime checks cannot start",
    async () => {
      const ready = async (
        spec: object,
        change?: (at: (name: string) => string) => Promise<void>,
      ) => {
        const { directory, at } = await fixture();
        await generateFromSpec({ directory, spec });
        await change?.(at);
        const report = await checkAddonReadiness({ directory, audit: false, planted: false });
        const found = (id: string) => report.checks.find((check) => check.id === id);
        return {
          report,
          found,
          status: Object.fromEntries(report.checks.map((c) => [c.id, c.status])),
        };
      };
      const memory = await ready(
        {
          ...baseSpec,
          store: "memory",
          minimalSubscriptionPlan: "BASIC",
          components: { invoices: { type: "sidebar", uses: ["invoices.list"] } },
        },
        async (at) => {
          await mkdir(at("src/lib"));
          await writeFile(
            at("src/lib/api.ts"),
            'export const api = "https://api.clockify.me/api";\n',
          );
        },
      );
      expect(memory.report.ready).toBe(false);
      expect(memory.status).toMatchObject({
        storage: "fail",
        plan: "fail",
        "source.hosts": "fail",
        runtime: "fail",
      });
      expect(memory.found("plan")?.message).toBe(
        "Raise minimalSubscriptionPlan in addon.spec.json or remove the operation: invoices.list needs STANDARD (invoicing).",
      );
      expect(memory.found("source.hosts")?.message).toContain("src/lib/api.ts:1.");
      expect(memory.found("runtime")?.message).toBe(
        "@apet97/clockify-addon-sdk does not load from this project. Run npm install, or npm run build in a linked SDK checkout.",
      );
      const worker = {
        ...project,
        runtime: "worker",
        store: "d1",
        jobs: { backfill: { concurrency: "one-per-workspace", every: "hour" } },
      };
      const newerMiniflare = async (at: (name: string) => string) => {
        await mkdir(at("node_modules/miniflare"), { recursive: true });
        await writeFile(
          at("node_modules/miniflare/package.json"),
          JSON.stringify({ name: "miniflare", engines: { node: ">=99.0.0" } }),
        );
      };
      const placeholder = await ready(worker, newerMiniflare);
      // The first deploy does this by itself, and only while the placeholder is there.
      expect(placeholder.found("deployment")).toMatchObject({
        status: "warn",
        message:
          "npm run deploy creates the D1 database and writes its ID to wrangler.toml. Keep the placeholder there until then.",
      });
      expect(placeholder.found("runtime")).toMatchObject({
        id: "runtime",
        status: "fail",
        message: `The D1 checks run miniflare, which needs Node 99.0.0 or later. This is Node ${process.versions.node}.`,
      });
      const cronless = await ready(worker, async (at) => {
        await newerMiniflare(at);
        const config = await readFile(at("wrangler.toml"), "utf8");
        await writeFile(
          at("wrangler.toml"),
          config
            .replace(/0{8}-0{4}-0{4}-0{4}-0{12}/, crypto.randomUUID())
            .replace(/^crons = .*$/m, ""),
        );
      });
      expect(cronless.found("deployment")?.message).toBe(
        "Before deployment, add the cron trigger to wrangler.toml.",
      );
      const drifted = await ready(project, (at) =>
        writeFile(at("src/generated/fixtures.ts"), "export {};\n"),
      );
      expect(drifted.status).toMatchObject({ spec: "fail" });
      expect(drifted.found("manifest")).toBeUndefined();
      const refused = await runCreator(["--ready", "--check"]);
      expect(refused.exitCode).toBe(1);
      expect(refused.stderr).toContain(
        "Use --ready with at most one directory, --plan and --json.",
      );
    },
    readinessTimeoutMs,
  );

  it(
    "fails readiness on the placeholder key and names the fix",
    async () => {
      const key = async (spec: object) => {
        const { directory } = await fixture();
        await generateFromSpec({ directory, spec });
        const report = await checkAddonReadiness({ directory, audit: false, planted: false });
        return report.checks.find((check) => check.id === "key");
      };
      expect(await key({ ...project, key: "replace-with-your-unique-addon-key" })).toMatchObject({
        id: "key",
        status: "fail",
        message:
          "The manifest key is the placeholder replace-with-your-unique-addon-key. Set key in addon.spec.json to the key of the add-on in the Developer Portal, then run npm run regenerate.",
      });
      expect(await key(project)).toMatchObject({
        id: "key",
        status: "pass",
        message: `The manifest key is ${project.key}.`,
      });
    },
    readinessTimeoutMs,
  );

  it("refuses Studio options and projects it cannot run", async () => {
    for (const args of [
      ["--studio", "--json"],
      ["--studio", "--port", "70000"],
      ["--studio", "one", "two"],
    ]) {
      const refused = await runCreator(args);
      expect(refused.exitCode).toBe(1);
      expect(refused.stderr).toContain(
        "Use --studio with at most one directory and a --port from 0 to 65535.",
      );
    }
    const { directory, at } = await fixture();
    await writeFile(at("package.json"), "{}");
    await expect(startAddonStudio({ directory, port: 0 })).rejects.toThrow(
      "Run the Studio in a project made by create-clockify-addon --spec.",
    );
  });

  it("passes job periods to the SDK, lists them as fixtures and refuses a job that cannot run again", async () => {
    const { directory, at } = await fixture();
    const spec = {
      ...project,
      jobs: { ...project.jobs, digest: { ...custom, every: "day" }, backfill: { every: "hour" } },
    } as const;
    await generateFromSpec({ directory, spec });
    expect(await readFile(at("src/generated/addon.ts"), "utf8")).toMatch(
      /backfill: handlers\.job\(\{\s*id: "backfill",\s*every: "hour",/,
    );
    expect(await readFile(at("src/generated/fixtures.ts"), "utf8")).toContain(
      'export const schedules: readonly string[] = ["backfill", "digest"];',
    );
    expect(() =>
      compileSpec({ ...baseSpec, jobs: { digest: { ...custom, every: "week" } } }),
    ).toThrow(
      "E_SPEC_SCHEMA $.jobs.digest.every — Expected one of 5 minutes, 10 minutes, 15 minutes, 20 minutes, 30 minutes, hour, day.",
    );
    const once = {
      ...custom,
      moves: { idle: ["running"], running: ["done"], done: [] },
      kinds: {
        sync: {
          from: ["idle"],
          running: "running",
          succeeded: "done",
          failed: "done",
          interrupted: "done",
        },
      },
    };
    expect(() => compileSpec({ ...baseSpec, jobs: { digest: { ...once, every: "day" } } })).toThrow(
      "Job digest: kind sync must also start from done to run on a schedule.",
    );
  });

  it("starts a job at each installation, without a handler file, and waits for it in the signed test", async () => {
    const { directory, at } = await fixture();
    const { handlers } = await generateFromSpec({
      directory,
      spec: {
        ...baseSpec,
        lifecycle: { installed: { start: "setup" }, deleted: {} },
        jobs: { setup: { every: "day", uses: ["tags.list"] } },
      },
    });
    expect(handlers).toEqual(["src/handlers/lifecycle.deleted.ts", "src/handlers/jobs.setup.ts"]);
    const read = (name: string) => readFile(at(name), "utf8");
    expect(await read("src/generated/addon.ts")).toContain('onInstalled: { start: "setup" }');
    expect(await read("src/generated/handlers.ts")).not.toContain("startJob");
    const signed = await read("tests/addon.e2e.test.ts");
    expect(signed).toContain('await finished("setup", "succeeded");');
    // The installation started it already, so the scheduled part asks only how its run ended.
    expect(signed).toContain('assert.equal(ended.get(job), "succeeded", job);');
    await generatedPages(at);
    const { addon } = (await import(at("src/generated/addon.ts"))) as {
      addon: { compile(): Promise<{ manifest: { scopes: string[] } }> };
    };
    expect((await addon.compile()).manifest.scopes).toEqual(["TAG_READ"]);
  });

  it("gives the handler of an installation a context without a Clockify client", async () => {
    const { directory, at } = await fixture();
    await generateFromSpec({
      directory,
      spec: { ...baseSpec, lifecycle: { installed: {}, deleted: {} } },
    });
    const context = await readFile(at("src/generated/context.ts"), "utf8");
    expect(context).toContain('"lifecycle.installed": SDK.InstalledContext<Settings>;');
    expect(context).not.toContain("operations");
  });

  it("names missing bootstrap files, unexpected folders and case-only renames", async () => {
    const { directory, at } = await fixture();
    await generateFromSpec({ directory, spec: project });
    await unlink(at("src/index.ts"));
    await expect(checkGeneratedAddon({ directory })).rejects.toMatchObject({
      code: "E_GENERATED_DRIFT",
      item: "src/index.ts",
    });
    await generateFromSpec({ directory });
    await checkGeneratedAddon({ directory });
    await mkdir(at("src/generated/sub"));
    for (const run of [checkGeneratedAddon, generateFromSpec])
      await expect(run({ directory })).rejects.toMatchObject({
        code: "E_SPEC_TARGET",
        item: "src/generated/sub",
      });
    await rm(at("src/generated/sub"), { recursive: true });
    await mkdir(at("src/handlers/lib"));
    await expect(checkGeneratedAddon({ directory })).rejects.toMatchObject({
      code: "E_UNUSED_HANDLER",
      item: "src/handlers/lib/",
    });
    await rm(at("src/handlers/lib"), { recursive: true });
    const renamed = { ...project, components: { Audit: project.components.audit } };
    await expect(generateFromSpec({ directory, spec: renamed })).rejects.toMatchObject({
      code: "E_SPEC_TARGET",
      item: "src/handlers/components.audit.ts",
    });
  });

  it("renames pristine Worker metadata and replaces explicit dependency specs", async () => {
    const { directory, at } = await fixture();
    const sdk = async () =>
      JSON.parse(await readFile(at("package.json"), "utf8")).dependencies[
        "@apet97/clockify-addon-sdk"
      ];
    const worker = { ...project, runtime: "worker", store: "d1" } as const;
    await generateFromSpec({ directory, spec: worker, sdkSpec: "file:first.tgz" });
    await generateFromSpec({
      directory,
      spec: { ...worker, key: "second" },
      sdkSpec: "file:second.tgz",
    });
    expect(JSON.parse(await readFile(at("package.json"), "utf8")).name).toBe("second");
    expect(await sdk()).toBe("file:second.tgz");
    expect(await readFile(at("wrangler.toml"), "utf8")).toContain('name = "second"');
    await generateFromSpec({ directory, spec: { ...project, key: "second" } });
    expect(await readdir(directory)).not.toContain("wrangler.toml");
    expect(await sdk()).toBe("file:second.tgz");
    await expect(generateFromSpec({ directory, sdkSpec: " " })).rejects.toMatchObject({
      code: "E_SPEC_SCHEMA",
      item: "sdkSpec",
    });
  });

  it("serves the spec icon and uses it for each component without its own", async () => {
    const { directory, at } = await fixture();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    await generateFromSpec({ directory, spec: project });
    await writeFile(at("icon.svg"), svg);
    await writeFile(at("plain.svg"), "plain text");
    await generateFromSpec({ directory, spec: { ...project, icon: "icon.svg" } });
    const manifest = JSON.parse(await readFile(at("manifest.json"), "utf8")) as {
      iconPath: string;
      components: { iconPath: string }[];
    };
    expect([manifest.iconPath, ...manifest.components.map((row) => row.iconPath)]).toEqual([
      "/icon.svg",
      "/icon.svg",
    ]);
    const pages = await generatedPages(at);
    expect(pages.assets["/icon.svg"]).toEqual({ type: "svg", body: svg });
    for (const [icon, reason] of [
      ["../icon.svg", "Keep the icon file inside the project."],
      ["missing.svg", "Add missing.svg to the project."],
      ["plain.svg", "Use an SVG image in plain.svg."],
    ])
      expect(() => compileSpec({ ...project, icon }, { directory })).toThrow(
        expect.objectContaining({ code: "E_SPEC_SCHEMA", item: "icon", reason }),
      );
  });

  it("generates a project from a spec with an icon on the first try", async () => {
    const { at } = await fixture();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    const spec = JSON.stringify({ ...project, icon: "icon.svg" });
    await writeFile(at("addon.spec.json"), spec);
    await writeFile(at("icon.svg"), svg);
    await mkdir(at("filled"));
    await writeFile(at("filled/icon.svg"), svg);
    await mkdir(at("inside"));
    await writeFile(at("inside/addon.spec.json"), spec);
    await writeFile(at("inside/icon.svg"), svg);
    const beside = await runCreator([at("beside"), "--spec", at("addon.spec.json")]);
    expect(beside.exitCode, beside.stderr).toBe(0);
    await generateFromSpec({ directory: at("filled"), spec: at("addon.spec.json") });
    await generateFromSpec({ spec: at("inside/addon.spec.json") });
    for (const directory of [at("beside"), at("filled"), at("inside")]) {
      expect(await readFile(join(directory, "icon.svg"), "utf8")).toBe(svg);
      await checkGeneratedAddon({ directory });
    }
  });

  it("styles every generated page and shows a readable result for each action reply", async () => {
    const { directory, at } = await fixture();
    await generateFromSpec({ directory, spec: project });
    expect(await readFile(at("src/handlers/settings.ts"), "utf8")).toContain(
      'defineComponent(page("settings"))',
    );
    const pages = await generatedPages(at);
    expect(pages.page("components.audit")).toEqual({
      title: project.name,
      scriptPath: "/assets/actions.js",
      stylePath: "/assets/page.css",
    });
    expect(pages.assets["/assets/page.css"].type).toBe("style");
    expect(pages.assets["/assets/page.css"].body).toMatch(/font:[^;]*sans-serif/);
    expect(pages.assets["/assets/page.css"].body).not.toMatch(/@import|url\(/);
    type Node = {
      tag: string;
      children: Node[];
      dataset: Record<string, string>;
      textContent?: string;

      click?: () => Promise<void>;
    };
    const element = (tag: string): Node & Record<string, unknown> => ({
      tag,
      children: [],
      dataset: {},
      append(...nodes: Node[]) {
        this.children.push(...nodes);
      },
      addEventListener(_type: string, listener: () => Promise<void>) {
        this.click = listener;
      },
      attributes: {} as Record<string, string>,
      setAttribute(name: string, value: string) {
        (this.attributes as Record<string, string>)[name] = value;
      },
      removeAttribute(name: string) {
        delete (this.attributes as Record<string, string>)[name];
      },
      getAttribute(name: string) {
        return (this.attributes as Record<string, string>)[name] ?? null;
      },
      querySelectorAll: () => [],
      childNodes: [],
      before() {},
    });
    const run = (pathname: string, replies: (Response | Error)[] = []) => {
      const app = element("main");
      const replaced: string[] = [];
      const sent: [string, RequestInit][] = [];
      runInContext(
        pages.assets["/assets/actions.js"].body,
        createContext({
          URL,
          location: { href: `https://addon.example${pathname}?auth_token=viewer`, pathname },
          history: {
            state: null,
            replaceState: (_: unknown, __: string, href: string) => replaced.push(href),
          },
          document: {
            documentElement: { hasAttribute: () => false },
            getElementById: () => app,
            body: element("body"),
            createElement: element,
          },
          DOMParser: class {
            parseFromString = () => ({ getElementById: () => ({ childNodes: ["New"] }) });
          },
          scrollX: 0,
          scrollY: 0,
          scrollTo() {},
          fetch: (path: string, init: RequestInit) => {
            // The page asks for itself again after an action that succeeds.
            if (init.method === "GET")
              return Promise.resolve(
                new Response("<main></main>", { headers: { "content-type": "text/html" } }),
              );
            sent.push([path, init]);
            const reply = replies.shift()!;
            return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
          },
        }),
      );
      return { app, replaced, sent };
    };
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    const refused = (reason: string) => json({ status: "refused", subjectId: "s", reason });
    const cases: [Response | Error, string, "done" | "failed"][] = [
      [
        json({ status: "started", subjectId: "s" }),
        "Started. The job runs in the background.",
        "done",
      ],
      [
        refused("open-subject-exists"),
        "Not started. A job of this type is already open in this workspace. Wait until it ends.",
        "failed",
      ],
      [refused("new-reason"), "Not started. Reason: new-reason.", "failed"],
      [
        json({
          status: "refused",
          code: "MIGRATION_OPEN",
          message: "Close the open migration first.",
        }),
        "Not started. Close the open migration first.",
        "failed",
      ],
      [json({ status: "refused" }), "Not started.", "failed"],
      [
        json({ status: "failed", message: "Clockify refused the read." }),
        "Clockify refused the read.",
        "failed",
      ],
      [json({ status: "failed" }), "The action failed. Try again later.", "failed"],
      [json({ ok: true }), "Done.", "done"],
      [json({ message: "Checked 3 users." }), "Checked 3 users.", "done"],
      [json("Queued."), "Queued.", "done"],
      [new Response(null, { status: 204 }), "Done.", "done"],
      [new Response(null, { status: 401 }), "Your session expired. Open the page again.", "failed"],
      [
        new Response(JSON.stringify({ ok: false, message: "You approved this week." }), {
          status: 403,
          headers: { "content-type": "application/json" },
        }),
        "You approved this week.",
        "failed",
      ],
      [
        new Response(null, { status: 503 }),
        "The request failed with HTTP 503. Try again later.",
        "failed",
      ],
      [
        new TypeError("Failed to fetch"),
        "The add-on did not answer. Check the connection and try again.",
        "failed",
      ],
    ];
    const { app, replaced, sent } = run(
      "/settings",
      cases.map(([reply]) => reply),
    );
    const [button, output] = app.children;
    expect([button.tag, button.textContent, output.tag]).toEqual(["button", "Start", "output"]);
    for (const [, text, outcome] of cases) {
      await button.click!();
      expect([
        output.textContent,
        output.dataset.outcome,
        (button as unknown as Element).getAttribute("aria-disabled"),
      ]).toEqual([text, outcome, null]);
    }
    expect(sent[0]).toEqual([
      "/actions/start",
      expect.objectContaining({
        method: "POST",
        mode: "same-origin",
        credentials: "omit",
        headers: { "content-type": "application/json", "x-addon-token": "viewer" },
        body: "{}",
      }),
    ]);
    const reasons = [
      "shutting-down",
      "already-running",
      "too-many-jobs",
      "invalid-kind",
      "invalid-state",
      "conflict",
      "open-subject-exists",
      "installation-removed",
      "lost-lease",
    ];
    const each = run("/settings", reasons.map(refused)).app.children;
    for (const reason of reasons) {
      await each[0].click!();
      expect(each[1].textContent).toMatch(/^Not started\. [A-Z]/);
      expect(each[1].textContent).not.toContain(reason);
    }
    expect(replaced).toEqual(["https://addon.example/settings"]);
    expect(run("/components/audit").app.children.map(({ tag }) => tag)).toEqual(["output"]);
  });
});
