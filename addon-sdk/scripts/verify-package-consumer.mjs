import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { collectDocumentationErrors } from "../../scripts/verify-docs.mjs";

const packageRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..");
function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: options.cwd ?? packageRoot,
    encoding: "utf8",
    stdio: options.stdio ?? "pipe",
  });
}

function packTarball(workspace) {
  const output = run("npm", [
    "pack",
    "--ignore-scripts",
    "--pack-destination",
    workspace,
    "--json",
  ]);
  const parsed = JSON.parse(output);
  return join(workspace, parsed[0].filename);
}

export function verifyStandalonePeers(dir) {
  const sdk = join(dir, "node_modules", "@apet97", "clockify-addon-sdk");
  for (const peer of ["@apet97/clockify115-sdk", "pg", "express"]) {
    if ([dir, sdk].some((base) => existsSync(join(base, "node_modules", peer))))
      throw new Error(`Standalone install unexpectedly includes ${peer}`);
  }
}

function prepareConsumer(workspace, name, type, tarball) {
  const dir = join(workspace, name);
  mkdirSync(dir);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ private: true, type, dependencies: {} }, null, 2),
    "utf8",
  );
  run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball], {
    cwd: dir,
    stdio: "inherit",
  });
  verifyStandalonePeers(dir);
  const notices = readFileSync(
    join(dir, "node_modules", "@apet97", "clockify-addon-sdk", "THIRD_PARTY_NOTICES.md"),
    "utf8",
  );
  for (const copyright of [
    "Copyright (c) 2018 Filip Skokan",
    "Copyright (c) 2015-2021 Evgeny Poberezkin",
    "Copyright (c) 2017 Evgeny Poberezkin",
  ]) {
    if (!notices.includes(copyright)) {
      throw new Error(`Packed SDK is missing third-party notice: ${copyright}`);
    }
  }
  return dir;
}

function javascriptTarget(target) {
  if (typeof target === "string") return /\.[cm]?js$/.test(target) ? target : undefined;
  if (!target) return undefined;
  for (const [condition, branch] of Object.entries(target)) {
    if (condition === "types") continue;
    const result = javascriptTarget(branch);
    if (result) return result;
  }
}

export function installedJsExports(packageDir) {
  const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
  const specifiers = [];
  for (const [key, entry] of Object.entries(manifest.exports)) {
    const target = javascriptTarget(entry);
    if (!target) continue;
    const specifier = manifest.name + key.slice(1);
    if (key.includes("*")) {
      const [prefix, suffix] = target.slice(2).split("*");
      for (const file of globSync(target.slice(2).replace("*", "**/*"), { cwd: packageDir })) {
        specifiers.push(
          specifier.replace("*", file.slice(prefix.length, file.length - suffix.length)),
        );
      }
    } else {
      specifiers.push(specifier);
    }
  }
  return specifiers.sort();
}

export async function verifyInstalledDocs(packageDir) {
  const documents = globSync("docs/**/*.md", { cwd: packageDir });
  if (!documents.length) throw new Error("Packed SDK is missing its Markdown documentation");
  const errors = await collectDocumentationErrors(packageDir, { documents, requiredFromIndex: [] });
  if (errors.length) throw new Error(errors.join("\n"));
}

function standaloneProbe(commonJs = false) {
  const imports = Object.entries({
    "stores/sql": "sql, defineInstallationTable",
    "stores/sqlite": "createSqliteDatabase",
    "stores/postgres": "createPostgresDatabase",
    "stores/d1": "createD1Database",
    jobs: "migrateJobs, createJobRunner",
    "ui/component": "renderComponentDocument, callView, callAction",
  }).map(([subpath, names]) => {
    const specifier = JSON.stringify("@apet97/clockify-addon-sdk/" + subpath);
    return commonJs
      ? `const { ${names} } = require(${specifier});`
      : `import { ${names} } from ${specifier};`;
  });
  return `${imports.join("\n")}
async function exerciseSubpaths() {
  const db = createSqliteDatabase(":memory:");
  try {
    await migrateJobs(db);
    await db.run(sql(defineInstallationTable({
      name: "consumer_items",
      columnsSql: "item_id TEXT NOT NULL",
      primaryKeySql: "workspace_id, addon_id, item_id",
    })));
    const runner = createJobRunner(db);
    await runner.repairInterrupted();
    await runner.shutdown();
    const rows = await db.run(sql("SELECT ? AS value", [42]));
    if (rows[0].value !== 42) throw new Error("SQLite query failed");
  } finally {
    db.close();
  }
  const unused = () => { throw new Error("Unexpected database access"); };
  const postgres = createPostgresDatabase({ connect: unused });
  const d1 = createD1Database({ prepare: unused, batch: unused });
  if (postgres.dialect !== "postgres" || d1.dialect !== "d1") throw new Error("Wrong dialect");
  const page = renderComponentDocument({ parentOrigin: "https://app.clockify.me", title: "Test" });
  if (page.status !== 200) throw new Error("Component render failed");
  const view = await callView("/views/page", "fixture", async () => Response.json("ok"));
  const action = await callAction("/actions/save", { page: 1 }, "fixture", async () => Response.json("saved"));
  if (view !== "ok" || action !== "saved") throw new Error("Component request failed");
}
`;
}

function runEsmConsumer(dir, jsExports) {
  const script = join(dir, "smoke.mjs");
  writeFileSync(
    script,
    `import assert from "node:assert/strict";
import { ClockifyAddon, ClockifyComponent, ClockifyManifest, ClockifySignatureParser, createClockifyNumberSetting, generated, testing, withClockifyVerifiedComponentRequest } from "@apet97/clockify-addon-sdk";
import * as clockify from "@apet97/clockify-addon-sdk/clockify";
import { createNodeHttpAddonServer } from "@apet97/clockify-addon-sdk/adapters";
import { generateTestKeys } from "@apet97/clockify-addon-sdk/testing";
import schema151 from "@apet97/clockify-addon-sdk/schemas/clockify-manifests/1.5.1.json" with { type: "json" };
import schema15 from "@apet97/clockify-addon-sdk/schemas/clockify-manifests/1.5.json" with { type: "json" };
import schemaProvenance from "@apet97/clockify-addon-sdk/schemas/clockify-manifests/provenance.json" with { type: "json" };
${standaloneProbe()}

for (const specifier of ${JSON.stringify(jsExports)}) await import(specifier);
await exerciseSubpaths();
assert.equal(ClockifyManifest.v1_5_1Builder().key("schema-probe").name("Schema probe").baseUrl("https://example.com").requireBasicPlan().build().schemaVersion, "1.5.1");
assert.equal(schema151.version, "1.5.1");
assert.equal(typeof ClockifyAddon, "function");
assert.equal(typeof ClockifyManifest.v1_5Builder, "function");
assert.equal(typeof generated.v1_5.ClockifyManifestBuilder, "function");
assert.equal(typeof clockify.verifyClockifyLifecycleRequest, "function");
assert.equal(typeof clockify.createClockifyTextSetting, "function");
assert.equal(typeof createClockifyNumberSetting, "function");
assert.equal(typeof withClockifyVerifiedComponentRequest, "function");
assert.equal(typeof testing.signTestToken, "function");
assert.equal(typeof generateTestKeys, "function");
assert.equal(schema15.version, "1.5");
assert.equal(schemaProvenance.schemas["1.5"].file, "1.5.json");

const esmKeys = await testing.generateTestKeys();
const esmToken = await testing.signTestToken(esmKeys.privateKey, "packed-consumer-addon", {
  workspaceId: "workspace-esm",
});
const esmClaims = await new ClockifySignatureParser(
  "packed-consumer-addon",
  esmKeys.publicKey,
).parseClaims(esmToken);
assert.equal(esmClaims.workspaceId, "workspace-esm");

const manifest = ClockifyManifest.v1_5Builder()
  .key("packed-consumer-addon")
  .name("Packed Consumer Add-on")
  .baseUrl("https://example.com/addon")
  .requireBasicPlan()
  .build();
const addon = new ClockifyAddon(manifest);
addon.registerComponent(
  ClockifyComponent.v1_5Builder().activityTab().allowAdmins().path("/component").label("Component").build(),
  () => ({ status: 200, body: "ok" }),
);

const server = createNodeHttpAddonServer(addon);
const port = await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => resolve(server.address().port));
});
try {
  const res = await fetch(\`http://127.0.0.1:\${port}/manifest\`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).key, "packed-consumer-addon");
} finally {
  await new Promise((resolve) => server.close(resolve));
}
`,
    "utf8",
  );
  run(process.execPath, [script], { cwd: dir, stdio: "inherit" });
}

function runCjsConsumer(dir, jsExports) {
  const script = join(dir, "smoke.cjs");
  writeFileSync(
    script,
    `const assert = require("node:assert/strict");
const sdk = require("@apet97/clockify-addon-sdk");
const clockify = require("@apet97/clockify-addon-sdk/clockify");
const adapters = require("@apet97/clockify-addon-sdk/adapters");
const testing = require("@apet97/clockify-addon-sdk/testing");
const schema151 = require("@apet97/clockify-addon-sdk/schemas/clockify-manifests/1.5.1.json");
const schema15 = require("@apet97/clockify-addon-sdk/schemas/clockify-manifests/1.5.json");
const schemaProvenance = require("@apet97/clockify-addon-sdk/schemas/clockify-manifests/provenance.json");
${standaloneProbe(true)}

(async () => {
  for (const specifier of ${JSON.stringify(jsExports)}) require(specifier);
  await exerciseSubpaths();
  assert.equal(sdk.ClockifyManifest.v1_5_1Builder().key("schema-probe").name("Schema probe").baseUrl("https://example.com").requireBasicPlan().build().schemaVersion, "1.5.1");
  assert.equal(schema151.version, "1.5.1");
  assert.equal(typeof sdk.ClockifyAddon, "function");
  assert.equal(typeof sdk.ClockifyManifest.v1_5Builder, "function");
  assert.equal(typeof sdk.generated.v1_5.ClockifyManifestBuilder, "function");
  assert.equal(typeof clockify.verifyClockifyLifecycleRequest, "function");
  assert.equal(typeof clockify.createClockifyTextSetting, "function");
  assert.equal(typeof sdk.createClockifyNumberSetting, "function");
  assert.equal(typeof sdk.withClockifyVerifiedComponentRequest, "function");
  assert.equal(typeof adapters.createNodeHttpAddonServer, "function");
  assert.equal(typeof testing.signTestToken, "function");
  assert.equal(schema15.version, "1.5");
  assert.equal(schemaProvenance.schemas["1.5"].file, "1.5.json");

  const cjsKeys = await testing.generateTestKeys();
  const cjsToken = await testing.signTestToken(cjsKeys.privateKey, "packed-consumer-addon", {
    workspaceId: "workspace-cjs",
  });
  const cjsClaims = await new sdk.ClockifySignatureParser(
    "packed-consumer-addon",
    cjsKeys.publicKey,
  ).parseClaims(cjsToken);
  assert.equal(cjsClaims.workspaceId, "workspace-cjs");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
`,
    "utf8",
  );
  run(process.execPath, [script], { cwd: dir, stdio: "inherit" });
}

function runTypeScriptConsumer(dir, typesRoot, tscBin) {
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          lib: ["ES2022"],
          strict: true,
          noEmit: true,
          resolveJsonModule: true,
          skipLibCheck: false,
          typeRoots: [typesRoot],
          types: ["node"],
        },
        include: ["smoke.ts"],
      },
      null,
      2,
    ),
    "utf8",
  );
  writeFileSync(
    join(dir, "smoke.ts"),
    `import {
  ClockifyAddon,
  ClockifyComponent,
  ClockifyManifest,
  createClockifyNumberSetting,
  generated,
  testing,
  withClockifyVerifiedComponentRequest,
  type ClockifyVerifiedWebhookRequestOptions,
} from "@apet97/clockify-addon-sdk";
import * as clockify from "@apet97/clockify-addon-sdk/clockify";
import { createNodeHttpAddonServer, handleFetchRequest } from "@apet97/clockify-addon-sdk/adapters";
import { generateTestKeys } from "@apet97/clockify-addon-sdk/testing";
import schema15 from "@apet97/clockify-addon-sdk/schemas/clockify-manifests/1.5.json" with { type: "json" };
import schemaProvenance from "@apet97/clockify-addon-sdk/schemas/clockify-manifests/provenance.json" with { type: "json" };

const manifest = ClockifyManifest.v1_5Builder()
  .key("typed-consumer-addon")
  .name("Typed Consumer Add-on")
  .baseUrl("https://example.com/addon")
  .requireBasicPlan()
  .build();
const addon = new ClockifyAddon(manifest);
addon.registerComponent(
  ClockifyComponent.v1_5Builder().activityTab().allowAdmins().path("/component").label("Component").build(),
  withClockifyVerifiedComponentRequest(
    clockify.createClockifySignatureParser("typed-consumer-addon"),
    async (_request, claims) => ({ status: 200, body: { user: claims.user } }),
  ),
);

const fixedWebhookOptions: ClockifyVerifiedWebhookRequestOptions = {
  expectedEventType: "EXPENSE_CREATED",
  expectedWebhookAuthToken: "stored-token",
};

const lookupWebhookOptions: ClockifyVerifiedWebhookRequestOptions = {
  expectedEventType: "EXPENSE_CREATED",
  getExpectedWebhookAuthToken: () => "stored-token",
};

// @ts-expect-error webhook wrappers must choose either a fixed token or a lookup, not both
const ambiguousWebhookOptions: ClockifyVerifiedWebhookRequestOptions = {
  expectedEventType: "EXPENSE_CREATED",
  expectedWebhookAuthToken: "stored-token",
  getExpectedWebhookAuthToken: () => "stored-token",
};

void createClockifyNumberSetting({ id: "n", name: "Number", accessLevel: "ADMINS", value: 1 });
void generated.v1_5.ClockifyManifestBuilder;
void testing.signTestToken;
void generateTestKeys;
void createNodeHttpAddonServer(addon);
void handleFetchRequest;
void schema15.version;
void schemaProvenance.supportedVersions;
void fixedWebhookOptions;
void lookupWebhookOptions;
void ambiguousWebhookOptions;
${standaloneProbe()}
`,
    "utf8",
  );
  run(process.execPath, [tscBin, "-p", "tsconfig.json", "--noEmit"], {
    cwd: dir,
    stdio: "inherit",
  });
}

function runCommonJsTypeScriptConsumer(dir, typesRoot, tscBin) {
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          lib: ["ES2022"],
          strict: true,
          noEmit: true,
          resolveJsonModule: true,
          skipLibCheck: false,
          typeRoots: [typesRoot],
          types: ["node"],
        },
        include: ["smoke.cts"],
      },
      null,
      2,
    ),
    "utf8",
  );
  writeFileSync(
    join(dir, "smoke.cts"),
    `import sdk = require("@apet97/clockify-addon-sdk");
import clockify = require("@apet97/clockify-addon-sdk/clockify");
import adapters = require("@apet97/clockify-addon-sdk/adapters");
import testing = require("@apet97/clockify-addon-sdk/testing");

void sdk.ClockifyAddon;
void sdk.ClockifyManifest.v1_5Builder;
void sdk.generated.v1_5.ClockifyManifestBuilder;
void clockify.verifyClockifyLifecycleRequest;
void adapters.createNodeHttpAddonServer;
void testing.generateTestKeys;
${standaloneProbe()}
`,
    "utf8",
  );
  run(process.execPath, [tscBin, "-p", "tsconfig.json", "--noEmit"], {
    cwd: dir,
    stdio: "inherit",
  });
}

function localPeer() {
  const repo = dirname(packageRoot);
  const candidates = [
    join(packageRoot, "node_modules/@apet97/clockify115-sdk"),
    join(repo, "node_modules/@apet97/clockify115-sdk"),
    resolve(repo, "../clockify-ts-sdk/wrapper"),
    resolve(repo, "../../.end-state/clockify-ts-sdk/wrapper"),
    resolve(repo, "../../clockify-ts-sdk/wrapper"),
    resolve(repo, "../../../clockify-ts-sdk/wrapper"),
  ];
  return candidates.find((dir) => existsSync(join(dir, "package.json")));
}

export function runMixedConsumer(dir) {
  const probe = "mixed-runtime.mjs";
  cpSync(join(packageRoot, "scripts", probe), join(dir, probe));
  run(process.execPath, [probe], { cwd: dir, stdio: "inherit" });
}

function runPeerConsumer(workspace, tarball, typesRoot, tscBin, peer) {
  const dir = prepareConsumer(workspace, "peer-consumer", "module", tarball);
  symlinkSync(realpathSync(peer), join(dir, "node_modules/@apet97/clockify115-sdk"), "junction");
  runMixedConsumer(dir);
  const probe = `import assert from "node:assert/strict";
import { ClockifySignatureParser } from "@apet97/clockify-addon-sdk/clockify";
import { createClockifyBridgeClient } from "@apet97/clockify-addon-sdk/clockify115";
import { defineAddon, handlersFor, json, managedSettings, number } from "@apet97/clockify-addon-sdk/define";
import { callAction, callView } from "@apet97/clockify-addon-sdk/ui/component";
import { STANDARD_JOB_STATES, job as preset } from "@apet97/clockify-addon-sdk/jobs";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { worker } from "@apet97/clockify-addon-sdk/runtime/worker";
import { generateTestKeys, signTestToken } from "@apet97/clockify-addon-sdk/testing";

async function smoke() {
  const key = "peer-probe";
  const publicOrigin = "https://addon.example";
  const parentOrigin = "https://app.clockify.me";
  const workspaceId = "a12345678901234567890123";
  const keys = await generateTestKeys();
  const componentToken = await signTestToken(keys.privateKey, key, {
    workspaceId, addonId: "addon", user: "viewer",
    backendUrl: "https://api.clockify.me/api", reportsUrl: "https://reports.api.clockify.me",
  });
  const bridge = await createClockifyBridgeClient({
    parser: new ClockifySignatureParser(key, keys.publicKey),
    tokenSource: { kind: "viewer", componentToken },
    parentOrigin, scopes: ["WORKSPACE_READ"], allowedOperations: ["workspaces.get"],
    fetch: async () => Response.json({ id: workspaceId }),
  });
  assert.equal((await bridge.workspace.workspaces.get()).id, workspaceId);
  const settings = managedSettings({
    tabs: { general: { name: "General", settings: { days: number({ name: "Days", value: 7 }) } } },
  });
  const { component, action, view, job } = handlersFor(settings);
  const convert = action({
    parseBody(input: { countText: string }) {
      if (typeof input.countText !== "string") throw new TypeError();
      return { count: Number(input.countText) };
    },
    handler: ({ body }) => ({ status: body.count }),
  });
  const convertPath = "/actions/convert";
  const reply = await callAction<typeof convert>(convertPath, { countText: "204" }, "fixture", async () => Response.json({ status: 204 }));
  assert.equal(reply?.status, 204);
  // @ts-expect-error The caller sends the parser input.
  const parsed: Parameters<typeof callAction<typeof convert>>[1] = { count: 204 };
  void parsed;
  type Wire = { countText: string };
  type Body = { count: number };
  type Values = { days: number };
  const transform = {
    parseBody(input: Wire) { return { count: Number(input.countText) }; },
    handler: ({ body }: { body: Body }) => body,
  };
  // @ts-expect-error A transforming parser requires Wire with explicit type arguments.
  action<never, Values, Body>(transform);
  // @ts-expect-error The same constraint applies to views.
  view<never, Values, Body>(transform);
  const explicit = action<never, Values, Body, Body, Wire>(transform);
  const wire: Parameters<typeof callAction<typeof explicit>>[1] = { countText: "42" };
  assert.equal(explicit.parseBody?.(wire).count, 42);
  // @ts-expect-error Parsed bodies are internal to the handler.
  const wrong: Parameters<typeof callAction<typeof explicit>>[1] = { count: 42 };
  void wrong;
  const custom = { toJSON() { return { at: new Date(0) }; } };
  const stamp = view({ handler: () => custom });
  const stored = await callView<typeof stamp>("/views/stamp", "fixture", async () => Response.json(custom));
  const at: string | undefined = stored?.at;
  assert.equal(at, new Date(0).toISOString());
  // @ts-expect-error A date nested in a toJSON result becomes text.
  const date: Date | undefined = stored?.at;
  void date;
  const run = () => true;
  const named = { ...STANDARD_JOB_STATES, oneOpenPerWorkspace: { job: "sync" } } as const;
  const base = { key, name: "Jobs", settings };
  const slotted = job({ states: named, concurrency: "one-per-job", run });
  const standard = preset({ id: "sync", run });
  await defineAddon({ ...base, jobs: { sync: slotted } }).compile();
  await defineAddon({ ...base, jobs: { sync: standard } }).compile();
  // @ts-expect-error A named slot must match the containing key.
  const inline = defineAddon({ ...base, jobs: { other: { id: "other", states: named, concurrency: "one-per-job", run } } });
  // @ts-expect-error A helper cannot erase the name of a slot.
  const inferred = defineAddon({ ...base, jobs: { other: slotted } });
  // @ts-expect-error A preset retains its ID.
  const mismatch = defineAddon({ ...base, jobs: { other: standard } });
  await assert.rejects(inline.compile(), /oneOpenPerWorkspace/);
  await assert.rejects(inferred.compile(), /oneOpenPerWorkspace/);
  await assert.rejects(mismatch.compile(), /match its name/);
  const bypass = { id: "sync", concurrency: "parallel", states: named, run } as const;
  // @ts-expect-error Presets reject custom states even on nonliteral inputs.
  assert.throws(() => preset(bypass), TypeError);
  const addon = defineAddon({
    key, name: "Peer probe", store: "memory", settings,
    actions: { convert },
    views: { days: { handler: ctx => ctx.settings.days.toFixed() } },
    components: { page: component.sidebar({
      uses: ["workspaces.get"], handler: async ctx => json({
        id: (await ctx.clockify.workspaces.get()).id, days: ctx.settings.days.toFixed(),
      }),
    }) },
  });
  const options = { publicOrigin, parentOrigin };
  const node = await serve(addon, { ...options, listener: false, env: {} });
  try {
    assert.deepEqual(node.addon.manifest.scopes, ["WORKSPACE_READ"]);
    const response = await worker(addon, options).fetch(new Request(publicOrigin + "/manifest"));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), JSON.parse(JSON.stringify(node.addon.manifest)));
  } finally {
    await node.close();
  }
}
smoke().catch(error => { console.error(error); process.exitCode = 1; });
`;
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        skipLibCheck: false,
        typeRoots: [typesRoot],
        types: ["node"],
      },
      include: ["smoke.mts", "smoke.cts"],
    }),
  );
  for (const ext of ["mts", "cts"]) writeFileSync(join(dir, "smoke." + ext), probe);
  for (const args of [[tscBin, "-p", "tsconfig.json"], ["smoke.mjs"], ["smoke.cjs"]])
    run(process.execPath, args, { cwd: dir, stdio: "inherit" });
  console.log(
    "Peer-linked ESM and CommonJS consumers passed strict TypeScript and runtime checks.",
  );
}

async function main() {
  const workspace = mkdtempSync(join(tmpdir(), "clockify-addon-sdk-consumer-"));
  try {
    const require = createRequire(import.meta.url);
    const tscBin = require.resolve("typescript/bin/tsc");
    const nodeTypesPackage = dirname(require.resolve("@types/node/package.json"));
    const undiciTypesPackage = dirname(require.resolve("undici-types/package.json"));
    const typesRoot = join(workspace, "types");
    const tempNodeModules = join(workspace, "node_modules");
    mkdirSync(typesRoot, { recursive: true });
    mkdirSync(tempNodeModules, { recursive: true });
    cpSync(nodeTypesPackage, join(typesRoot, "node"), { recursive: true });
    cpSync(undiciTypesPackage, join(tempNodeModules, "undici-types"), { recursive: true });
    const tarball = packTarball(workspace);
    const esmConsumer = prepareConsumer(workspace, "esm-consumer", "module", tarball);
    const packageDir = join(esmConsumer, "node_modules", "@apet97", "clockify-addon-sdk");
    await verifyInstalledDocs(packageDir);
    const jsExports = installedJsExports(packageDir);
    runCjsConsumer(prepareConsumer(workspace, "cjs-consumer", "commonjs", tarball), jsExports);
    runTypeScriptConsumer(
      prepareConsumer(workspace, "ts-consumer", "module", tarball),
      typesRoot,
      tscBin,
    );
    runCommonJsTypeScriptConsumer(
      prepareConsumer(workspace, "cts-consumer", "commonjs", tarball),
      typesRoot,
      tscBin,
    );
    runEsmConsumer(esmConsumer, jsExports);
    const peer = localPeer();
    if (peer) runPeerConsumer(workspace, tarball, typesRoot, tscBin, peer);
    else console.log("No local Clockify client found. Verified standalone consumers only.");
    console.log(
      "verify:package-consumer OK - packed tarball ships third-party notices, imports in ESM and CJS consumers, signs/verifies test tokens, and type-checks in ESM and CJS TypeScript consumers.",
    );
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await main();
