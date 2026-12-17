import { moduleSpecifiers } from "../../scripts/javascript-runtime-inspection.mjs";
import { createRequire, isBuiltin } from "node:module";
import { fileURLToPath } from "node:url";
import * as path from "node:path";
import { readFileSync } from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, "..", "dist");
const require = createRequire(import.meta.url);

const fail = (msg) => {
  throw new Error("verify:dist FAILED — " + msg);
};
const expectFn = (label, v) => {
  if (typeof v !== "function") fail(`${label} is not a function (got ${typeof v})`);
};
const expectObj = (label, v) => {
  if (v === null || typeof v !== "object") fail(`${label} is not an object (got ${typeof v})`);
};

function assertNoNodeImportsInPortableGraph() {
  const visited = new Set();
  const stack = [
    "index.js",
    "clockify/index.js",
    "clockify115/index.js",
    "stores/sql.js",
    "stores/d1.js",
    "jobs/index.js",
    "define/index.js",
    "runtime/worker.js",
    "ui/component.js",
    "ui/blocks.js",
    "client/index.js",
    "testing/index.js",
    "ui/index.js",
    "adapters/fetch.js",
  ].map((entry) => path.join(dist, "esm", entry));
  while (stack.length > 0) {
    const file = stack.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    const source = readFileSync(file, "utf8");
    for (const { value: specifier } of moduleSpecifiers(source)) {
      if (specifier.startsWith("node:") || isBuiltin(specifier)) {
        fail(`portable entry graph imports '${specifier}' via ${path.relative(dist, file)}`);
      }
      if (specifier.startsWith(".")) {
        stack.push(path.join(path.dirname(file), specifier));
      }
    }
  }
}
assertNoNodeImportsInPortableGraph();

const storeFunctions = [
  "createClockifyStores",
  "initializeClockifyStores",
  "WebhookLeaseExpiredError",
  "defineInstallationTable",
  "migrate",
  "sql",
];
const subpaths = {
  clockify: ["createClockifyRequestIdMiddleware", "redactClockifyError"],
  clockify115: [
    "BridgeGuardError",
    "classifyClockifyFailure",
    "compileManifestScopeGuard",
    "createBridgeGuard",
    "createClockifyBridgeClient",
    "serviceOrigins",
  ],
  "stores/sql": [
    "defineInstallationTable",
    "sql",
    "sqlText",
    "sqlOptionalText",
    "sqlInt",
    "firstRow",
    "translatePostgresPlaceholders",
    "migrate",
  ],
  "stores/sqlite": [...storeFunctions, "createSqliteDatabase", "createSqliteClockifyStores"],
  "stores/postgres": [...storeFunctions, "createPostgresDatabase", "createPostgresClockifyStores"],
  "stores/d1": [...storeFunctions, "createD1Database", "createD1ClockifyStores"],
  jobs: [
    "createJobStore",
    "createJobRunner",
    "defineJobStates",
    "job",
    "JobFenceError",
    "JobAdmissionTimeoutError",
    "JobRepairPendingError",
    "migrateJobs",
  ],
  define: [
    "AddonDefinitionError",
    "defineAddon",
    "handlersFor",
    "httpResponse",
    "json",
    "webhook",
    "action",
    "view",
    "job",
    "hostedSettings",
    "managedSettings",
    "checkbox",
    "dropdown",
    "dropdownMultiple",
    "text",
    "number",
    "link",
    "userDropdown",
    "userDropdownMultiple",
    "tab",
    "group",
    "header",
  ],
  "runtime/node": ["serve"],
  "runtime/worker": ["worker"],
  "ui/component": [
    "buildComponentBootstrap",
    "renderComponentDocument",
    "defineComponent",
    "mountClockifyComponent",
    "callAction",
    "callView",
  ],
  "ui/blocks": [
    "html",
    "unsafeHtml",
    "table",
    "list",
    "form",
    "parseForm",
    "FormError",
    "pageScript",
  ],
};
for (const [subpath, functions] of Object.entries(subpaths)) {
  const specifier = "@apet97/clockify-addon-sdk/" + subpath;
  const modules = { esm: await import(specifier), cjs: require(specifier) };
  for (const [format, entry] of Object.entries(modules)) {
    const label = format + " /" + subpath;
    for (const name of functions) expectFn(label + " " + name, entry[name]);
    if (subpath === "define") {
      expectObj(label + " component", entry.component);
      expectFn(label + " component.sidebar", entry.component.sidebar);
    }
  }
}

const esm = await import(path.join(dist, "esm", "index.js")).catch((e) =>
  fail("ESM import threw: " + e.message),
);
const esmAdapters = await import(path.join(dist, "esm", "adapters", "index.js")).catch((e) =>
  fail("ESM /adapters import threw: " + e.message),
);
const esmClient = await import(path.join(dist, "esm", "client", "index.js")).catch((e) =>
  fail("ESM /client import threw: " + e.message),
);
const esmUi = await import(path.join(dist, "esm", "ui", "index.js")).catch((e) =>
  fail("ESM /ui import threw: " + e.message),
);
for (const name of [
  "ClockifyAddon",
  "ClockifyManifest",
  "ClockifyComponent",
  "ClockifyScope",
  "ClockifySignatureParser",
  "createClockifyNumberSetting",
  "withClockifyVerifiedComponentRequest",
]) {
  if (!(name in esm)) fail(`ESM build is missing named export '${name}'`);
}
expectFn("esm.ClockifyAddon", esm.ClockifyAddon);
expectFn("esm.ClockifyManifest.v1_4Builder", esm.ClockifyManifest.v1_4Builder);
expectFn("esm.ClockifyComponent.v1_4Builder", esm.ClockifyComponent.v1_4Builder);
expectObj("esm.ClockifyScope", esm.ClockifyScope);
if (esm.ClockifyScope.PROJECT_READ !== "PROJECT_READ")
  fail("esm.ClockifyScope.PROJECT_READ missing");
expectFn("esm.createClockifyNumberSetting", esm.createClockifyNumberSetting);
expectFn("esm.withClockifyVerifiedComponentRequest", esm.withClockifyVerifiedComponentRequest);
expectFn("esm /adapters createNodeHttpAddonServer", esmAdapters.createNodeHttpAddonServer);
expectFn("esm /client ClockifyAddonClient", esmClient.ClockifyAddonClient);
expectFn("esm /ui createClockifyBridge", esmUi.createClockifyBridge);

const esmClockify = await import(path.join(dist, "esm", "clockify", "index.js")).catch((e) =>
  fail("ESM /clockify import threw: " + e.message),
);
const esmTesting = await import("@apet97/clockify-addon-sdk/testing");
const { generateTestKeys, signTestToken } = esmTesting;
expectFn("esm /clockify ClockifyAddon", esmClockify.ClockifyAddon);
expectFn("esm /clockify createClockifyTextSetting", esmClockify.createClockifyTextSetting);
expectFn("esm /testing generateTestKeys", esmTesting.generateTestKeys);
expectFn("esm root testing.signTestToken", esm.testing && esm.testing.signTestToken);

const cjs = require(path.join(dist, "cjs", "index.js"));
const cjsAdapters = require(path.join(dist, "cjs", "adapters", "index.js"));
const cjsClockify = require(path.join(dist, "cjs", "clockify", "index.js"));
const cjsTesting = require(path.join(dist, "cjs", "testing", "index.js"));
const cjsClient = require(path.join(dist, "cjs", "client", "index.js"));
const cjsUi = require(path.join(dist, "cjs", "ui", "index.js"));
for (const name of [
  "ClockifyAddon",
  "ClockifyManifest",
  "ClockifyComponent",
  "ClockifyScope",
  "ClockifySignatureParser",
  "createClockifyNumberSetting",
  "withClockifyVerifiedComponentRequest",
]) {
  if (!(name in cjs)) fail(`CJS build is missing export '${name}'`);
}
expectFn("cjs.ClockifyAddon", cjs.ClockifyAddon);
expectFn("cjs.createClockifyNumberSetting", cjs.createClockifyNumberSetting);
expectFn("cjs.withClockifyVerifiedComponentRequest", cjs.withClockifyVerifiedComponentRequest);
expectFn("cjs /adapters createNodeHttpAddonServer", cjsAdapters.createNodeHttpAddonServer);
expectFn("cjs /clockify ClockifyAddon", cjsClockify.ClockifyAddon);
expectFn("cjs /clockify createClockifyTextSetting", cjsClockify.createClockifyTextSetting);
expectFn("cjs /testing generateTestKeys", cjsTesting.generateTestKeys);
expectFn("cjs /client ClockifyAddonClient", cjsClient.ClockifyAddonClient);
expectFn("cjs /ui createClockifyBridge", cjsUi.createClockifyBridge);

const {
  ClockifyAddon,
  ClockifyManifest,
  ClockifyComponent,
  createClockifySignatureParser,
  verifyClockifyComponentRequest,
  isClockifyAdminRole,
} = esm;
const keys = await generateTestKeys();
const parser = createClockifySignatureParser("my-clockify-addon", { publicKey: keys.publicKey });
const { createNodeHttpAddonServer } = await import("@apet97/clockify-addon-sdk/adapters/node");

const manifest = ClockifyManifest.v1_5Builder()
  .key("my-clockify-addon")
  .name("My Add-on")
  .baseUrl("https://example.com/addon")
  .requireBasicPlan()
  .build();

const addon = new ClockifyAddon(manifest);
addon.registerComponent(
  ClockifyComponent.v1_5Builder()
    .activityTab()
    .allowAdmins()
    .path("/component")
    .label("Activity Tab")
    .build(),
  async (request) => {
    const verification = await verifyClockifyComponentRequest(parser, request);
    if (!verification.ok) return { status: 401, body: "Unauthorized" };
    if (!isClockifyAdminRole(verification.claims.workspaceRole))
      return { status: 403, body: "Admins only" };
    return {
      status: 200,
      headers: { "content-type": "text/html" },
      body: "<html><body>Hello Clockify!</body></html>",
    };
  },
);

const server = createNodeHttpAddonServer(addon);
const port = await new Promise((resolve, reject) =>
  server.once("error", reject).listen(0, "127.0.0.1", () => resolve(server.address().port)),
);
try {
  const res = await fetch(`http://127.0.0.1:${port}/manifest`);
  if (res.status !== 200) fail(`GET /manifest returned ${res.status}`);
  if (res.headers.get("content-type") !== "application/json")
    fail("GET /manifest content-type not application/json");
  const body = await res.json();
  if (body.key !== "my-clockify-addon") fail(`served wrong manifest (key=${body.key})`);
  if (body.schemaVersion !== "1.5") fail(`served wrong schemaVersion (${body.schemaVersion})`);

  for (const [workspaceRole, expected] of [
    [undefined, 401],
    ["USER", 403],
    ["OWNER", 200],
  ]) {
    const url = new URL(`http://127.0.0.1:${port}/component`);
    if (workspaceRole) {
      url.searchParams.set(
        "auth_token",
        await signTestToken(keys.privateKey, manifest.key, { workspaceRole }),
      );
    }
    const component = await fetch(url);
    await component.body?.cancel();
    if (component.status !== expected)
      fail(
        `Component (${workspaceRole ?? "unsigned"}) returned ${component.status}, expected ${expected}`,
      );
  }

  const miss = await fetch(`http://127.0.0.1:${port}/nope`);
  await miss.body?.cancel();
  if (miss.status !== 404) fail(`GET /nope returned ${miss.status}, expected 404`);
} finally {
  await new Promise((resolve) => server.close(resolve));
}

console.log(
  "verify:dist OK — ESM + CJS exports resolve and the README quick-start checks manifest, authentication, and admin access.",
);
