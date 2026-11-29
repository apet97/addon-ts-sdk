import { execFileSync } from "node:child_process";
import {
  cpSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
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

function prepareConsumer(workspace, name, type, tarball) {
  const dir = join(workspace, name);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ private: true, type, dependencies: {} }, null, 2),
    "utf8",
  );
  run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball], {
    cwd: dir,
    stdio: "inherit",
  });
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

for (const specifier of ${JSON.stringify(jsExports)}) await import(specifier);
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

(async () => {
  for (const specifier of ${JSON.stringify(jsExports)}) require(specifier);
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
`,
    "utf8",
  );
  run(process.execPath, [tscBin, "-p", "tsconfig.json", "--noEmit"], {
    cwd: dir,
    stdio: "inherit",
  });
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
    mkdirSync(join(workspace, "esm-consumer"), { recursive: true });
    mkdirSync(join(workspace, "cjs-consumer"), { recursive: true });
    mkdirSync(join(workspace, "ts-consumer"), { recursive: true });
    mkdirSync(join(workspace, "cts-consumer"), { recursive: true });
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
    console.log(
      "verify:package-consumer OK - packed tarball ships third-party notices, imports in ESM and CJS consumers, signs/verifies test tokens, and type-checks in ESM and CJS TypeScript consumers.",
    );
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await main();
