import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { format } from "prettier";
import { inspectRuntimeJavaScript } from "../../scripts/javascript-runtime-inspection.mjs";
import schema from "../addon.spec.schema.json" with { type: "json" };
import { WRANGLER_COMPATIBILITY_DATE } from "../src/wrangler-date.mjs";

const pairs = [
  ["node", "memory"],
  ["node", "sqlite"],
  ["node", "postgres"],
  ["worker", "memory"],
  ["worker", "d1"],
];
/** A project mostly waits for one process at a time, so three of them use the cores of a CI machine. */
const atOnce = 3;
const entryEvents = [
  "NEW_TIME_ENTRY",
  "TIMER_STOPPED",
  "TIME_ENTRY_UPDATED",
  "TIME_ENTRY_SPLIT",
  "TIME_ENTRY_DELETED",
  "TIME_ENTRY_RESTORED",
];
const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (path) => readFileSync(path, "utf8");
const install = [
  "install",
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  "--prefer-offline",
];

/** Pack a built package of the clockify-ts-sdk checkout from a disposable copy into temp. */
export function packPeer(sdk, temp, folder) {
  const source = join(sdk, folder);
  const stage = join(temp, folder);
  const pkg = JSON.parse(read(join(source, "package.json")));
  mkdirSync(stage);
  for (const name of ["package.json", ...pkg.files])
    cpSync(join(source, name), join(stage, name), { recursive: true });
  const [{ filename }] = JSON.parse(
    execFileSync(
      "npm",
      ["pack", "--ignore-scripts", "--json", "--pack-destination", temp],
      { cwd: stage, encoding: "utf8" },
    ),
  );
  return join(temp, filename);
}

const managed = {
  tabs: [
    {
      id: "general",
      name: "General",
      header: { title: "Settings" },
      groups: [
        {
          id: "fields",
          title: "Fields",
          header: "Configure the audit",
          settings: Object.entries({
            TXT: "Text",
            NUMBER: 1,
            DROPDOWN_SINGLE: "a",
            DROPDOWN_MULTIPLE: ["a"],
            CHECKBOX: true,
            LINK: "https://example.invalid",
            USER_DROPDOWN_SINGLE: "user",
            USER_DROPDOWN_MULTIPLE: ["user"],
          }).map(([type, value]) => ({
            id: type,
            name: type,
            type,
            value,
            ...(type.startsWith("DROPDOWN") && { allowedValues: ["a", "b"] }),
          })),
        },
      ],
    },
  ],
};

function fixture(runtime, store, events) {
  const durable = store !== "memory";
  const allComponents = runtime === "node" && !durable;
  return {
    specVersion: 2,
    runtime,
    store,
    key: `spec-${runtime}-${store}`,
    name: "Entry audit",
    components: {
      ...(allComponents &&
        Object.fromEntries(
          schema.definitions.component.properties.type.enum
            .filter((type) => !["sidebar", "widget"].includes(type))
            .map((type) => [type.split(".")[0], { type }]),
        )),
      audit: {
        type: "sidebar",
        accessLevel: "ADMINS",
        uses: ["workspaces.get"],
        views: { rows: { uses: ["users.list"] } },
      },
      summary: {
        type: "widget",
        width: 40,
        height: 30,
        options: { extension: { enabled: true } },
      },
    },
    actions: {
      refresh: { uses: ["timeEntries.listForUser"] },
      ...(durable && { sync: { start: "custom" } }),
    },
    ...(allComponents && {
      views: { shared: { uses: ["sharedReports.view"] } },
      acceptUnverifiedOperations: ["sharedReports.view"],
    }),
    webhooks: {
      count: {
        events: entryEvents,
        uses: ["timeEntries.get"],
      },
      notice: { events: "NEW_INVOICE", mode: "once" },
      other: { events, path: "/webhooks/other" },
    },
    lifecycle: {
      installed: durable ? { start: "backfill" } : {},
      deleted: {},
      settingsUpdated: {},
      statusChanged: {},
    },
    settings:
      store === "sqlite"
        ? {
            kind: "hosted",
            actions: { start: { start: "backfill" } },
          }
        : managed,
    ...(durable && {
      migrations: [
        {
          version: 1,
          statements: ["CREATE TABLE audit (id TEXT PRIMARY KEY)"],
        },
      ],
      jobs: {
        backfill: {
          concurrency: "one-per-workspace",
          every: "hour",
          uses: ["workspaces.get"],
        },
        custom: {
          concurrency: "one-per-job",
          every: "day",
          initial: "idle",
          open: ["running"],
          moves: { idle: ["running"], running: ["idle"] },
          kinds: {
            sync: {
              from: ["idle"],
              running: "running",
              succeeded: "idle",
              failed: "idle",
              interrupted: "idle",
            },
          },
        },
      },
    }),
  };
}

async function exerciseHandlers(at, spec) {
  const durable = spec.store !== "memory";
  const typed = (source) => format(source, { parser: "typescript" });
  const handler =
    await typed(`import {defineComponent} from "@apet97/clockify-addon-sdk/ui/component";
    import type {ComponentHandler} from "../generated/handlers.js";
    import {page} from "../generated/pages.js";
    const handler: ComponentHandler<"components.audit"> = async ctx=>{
      const workspace = await ctx.clockify.workspaces.get();
      if (workspace.id!==ctx.workspaceId) throw Error("Unexpected workspace.");
      ${
        durable
          ? `if (!ctx.db) throw Error("Missing database.");
      await ctx.db.run({sql:"SELECT id FROM audit",params:[]});
      const run=await ctx.jobs.start("backfill");
      // The installation starts the same job, and a person can open the page before that run has ended.
      const done=run.status==="started" ? (await run.completion).status==="succeeded" : run.reason==="open-subject-exists";
      if (!done) throw Error("Backfill failed.");`
          : ""
      }
      return defineComponent({...page("components.audit"), body: workspace.name})(ctx);
    };
    export default handler;`);
  writeFileSync(at("src/handlers/components.audit.ts"), handler);
  writeFileSync(
    at("src/handlers/webhooks.notice.ts"),
    await typed(`import {httpResponse} from "@apet97/clockify-addon-sdk/define";
      import type {WebhookHandler} from "../generated/handlers.js";
      const handled=new Set<string | undefined>();
      const notice:WebhookHandler<"webhooks.notice">=ctx=>{
        if(handled.has(ctx.payload.id)) throw Error("Duplicate once delivery.");
        handled.add(ctx.payload.id);
        return httpResponse({status:200});
      };
      export default notice;`),
  );
  const probe =
    await typed(`import type {AddonSpec, DoctorOptions} from "create-clockify-addon";
    import {ADDON_SCOPE_OPERATIONS} from "@apet97/clockify115-sdk/addon-scopes";
    import type {ComponentHandler, ActionHandler, WebhookHandler, LifecycleHandler${durable ? ",JobHandler" : ""}} from "../src/generated/handlers.js";
    export const spec = ${JSON.stringify(spec)} as const satisfies AddonSpec;
    export const options:DoctorOptions={spec,operations:ADDON_SCOPE_OPERATIONS};
    export const page:ComponentHandler<"components.audit">=ctx=>{
      void ctx.clockify.workspaces.get();
      // @ts-expect-error The workspace is already bound.
      void ctx.clockify.workspaces.get({workspaceId:"another"});
      // @ts-expect-error Only the nested view can list users.
      void ctx.clockify.users.list({});
      // @ts-expect-error This setting is not declared.
      void ctx.settings.absent;
      ${spec.store !== "sqlite" ? "return ctx.settings.NUMBER.toFixed();" : ""}
    };
    export const action:ActionHandler<"actions.refresh">=ctx=>{
      // @ts-expect-error This operation belongs to the webhook.
      void ctx.clockify.timeEntries.get;
    };
    export const hook:WebhookHandler<"webhooks.count">=ctx=>{
      // @ts-expect-error Neither time entry event has an assignment ID.
      void ctx.payload.assignmentId;
      return ctx.payload.timeInterval.start;
    };
    export const deleted:LifecycleHandler<"lifecycle.deleted">=ctx=>{
      // @ts-expect-error DELETED has no Clockify client.
      void ctx.clockify;
    };
    ${
      durable
        ? `export const job:JobHandler<"jobs.backfill">=ctx=>{
      // @ts-expect-error This operation belongs to the view.
      void ctx.clockify.users;
      return ctx.clockify.workspaces.get();
    };`
        : ""
    }`);
  writeFileSync(at("tests/handlers.probe.ts"), probe);
  return handler;
}

async function postgresCheck(url) {
  const { Pool } = await import("pg");
  const pool = new Pool({
    connectionString: url,
    connectionTimeoutMillis: 5000,
  });
  try {
    const {
      rows: [{ server_version_num: version }],
    } = await pool.query("SHOW server_version_num");
    assert.equal(
      Math.floor(Number(version) / 10000),
      16,
      "Use a PostgreSQL 16 test database.",
    );
    return (
      await pool.query(
        "SELECT nspname FROM pg_namespace WHERE nspname ~ '^addon_[a-f0-9]{32}$' ORDER BY 1",
      )
    ).rows;
  } finally {
    await pool.end();
  }
}

function filesRecursively(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(directory, entry.name);
    return entry.isDirectory() ? filesRecursively(fullPath) : [fullPath];
  });
}

function verifyWorkerBundle(bundleDirectory, variant) {
  const javascriptFiles = filesRecursively(bundleDirectory).filter((file) =>
    file.endsWith(".js"),
  );
  if (javascriptFiles.length === 0) {
    throw new Error(
      `${variant.name}: Wrangler dry-run did not emit a JavaScript bundle.`,
    );
  }
  for (const file of javascriptFiles) {
    const findings = inspectRuntimeJavaScript(readFileSync(file, "utf8"));
    if (findings.length > 0) {
      const details = findings
        .map(
          (finding) =>
            `${finding.kind} at ${finding.line}:${finding.column + 1} (${finding.message})`,
        )
        .join(", ");
      throw new Error(
        `${variant.name}: bundled Worker contains forbidden runtime syntax in ${file}: ${details}.`,
      );
    }
  }
  console.log(
    `${variant.name}: bundled Worker contains no runtime AJV compiler or string eval.`,
  );
}

/** Build the Worker as `wrangler deploy` would, without a deployment. Returns the folder of the bundle. */
export function verifyWrangler(directory, variant) {
  const wranglerToml = readFileSync(join(directory, "wrangler.toml"), "utf8");
  assert.match(wranglerToml, /^main = "src\/index\.ts"$/m);
  assert.equal(
    /^compatibility_date = "([^"]+)"$/m.exec(wranglerToml)?.[1],
    WRANGLER_COMPATIBILITY_DATE,
  );
  const bundleDirectory = join(directory, ".wrangler-verify-bundle");
  execFileSync(
    "npm",
    [
      "exec",
      "--",
      "wrangler",
      "deploy",
      "--outdir",
      bundleDirectory,
      "--dry-run",
    ],
    {
      cwd: directory,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      stdio: "inherit",
    },
  );
  verifyWorkerBundle(bundleDirectory, variant);
  return bundleDirectory;
}

export async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

/**
 * What a started project must answer to a request without a signature, whatever runs it: a manifest that the installed
 * SDK accepts, 404 for an unknown path and 401 for each page. `request` takes a path. Returns the manifest.
 */
export async function verifyOpenRoutes(request, directory) {
  const { validateClockifyManifest } = createRequire(
    join(directory, "package.json"),
  )("@apet97/clockify-addon-sdk");
  const served = await request("/manifest");
  assert.equal(served.status, 200);
  const manifest = await served.json();
  const validation = validateClockifyManifest(manifest);
  assert.equal(validation.ok, true, JSON.stringify(validation));
  const paths = (manifest.components ?? []).map(({ path }) => [path, 401]);
  for (const [path, status] of [["/missing", 404], ...paths]) {
    const response = await request(path);
    await response.body?.cancel();
    assert.equal(response.status, status, path);
  }
  return manifest;
}

const publicOrigin = "https://probe.example";
const operatorSettings = () => ({
  PUBLIC_BASE_URL: publicOrigin,
  CLOCKIFY_PARENT_ORIGIN: "https://app.clockify.me",
  ADDON_KEY: randomBytes(32).toString("base64"),
});

async function bundledWorker(bundle, spec, directory) {
  const { Miniflare, convertV4MiniflareOptions } = await import("miniflare");
  const started = async (bindings, check) => {
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        compatibilityDate: WRANGLER_COMPATIBILITY_DATE,
        modules: true,
        script: read(join(bundle, "index.js")),
        bindings,
        ...(spec.store === "d1" && { d1Databases: ["DB"] }),
      }),
    );
    try {
      await check((path) => mf.dispatchFetch(publicOrigin + path));
    } finally {
      await mf.dispose();
    }
  };
  await started(operatorSettings(), async (request) => {
    const manifest = await verifyOpenRoutes(request, directory);
    assert.equal(manifest.key, spec.key);
    assert.equal(manifest.baseUrl, publicOrigin);
    assert.equal((await request("/healthz")).status, 200);
  });
  const { PUBLIC_BASE_URL: _origin, ...incomplete } = operatorSettings();
  await started(incomplete, async (request) =>
    assert.equal((await request("/manifest")).status, 503),
  );
}

/** Start the project as its start script does: it refuses without its public origin, and serves with it. */
async function startedNode(directory, spec) {
  const args = ["--import", "tsx", "src/index.ts"];
  const port = await freePort();
  const env = {
    ...process.env,
    ...operatorSettings(),
    ALLOW_EPHEMERAL_STORAGE: "true",
    PORT: String(port),
  };
  const refused = spawnSync(process.execPath, args, {
    cwd: directory,
    encoding: "utf8",
    env: { ...env, PUBLIC_BASE_URL: undefined },
    timeout: 60_000,
  });
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(
    refused.stderr,
    /Set PUBLIC_BASE_URL to the public HTTPS origin/,
  );
  const child = spawn(process.execPath, args, {
    cwd: directory,
    env,
    stdio: "inherit",
  });
  const exit = once(child, "exit");
  const request = (path) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      signal: AbortSignal.timeout(5_000),
    });
  try {
    const deadline = Date.now() + 60_000;
    while (
      !(await request("/healthz").then(
        ({ ok }) => ok,
        () => false,
      ))
    ) {
      assert.equal(child.exitCode, null, "The project stopped at its start.");
      assert.ok(Date.now() < deadline, "The project did not start.");
      await sleep(100);
    }
    const manifest = await verifyOpenRoutes(request, directory);
    assert.equal(manifest.key, spec.key);
    assert.equal(manifest.baseUrl, publicOrigin);
  } finally {
    child.kill("SIGTERM");
    await exit;
  }
}

function packWorkspace(workspace, temp) {
  const output = execFileSync(
    "npm",
    [
      "pack",
      "--ignore-scripts",
      "--pack-destination",
      temp,
      "--json",
      "-w",
      workspace,
    ],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  const [{ filename } = {}] = JSON.parse(output);
  if (!filename)
    throw new Error(`Packed ${workspace} tarball was not created.`);
  return join(temp, filename);
}

async function verifySpecScaffolds(temp) {
  const linked = join(root, "node_modules/@apet97/clockify115-sdk");
  assert.ok(
    existsSync(linked),
    "Spec scaffolds need the built Clockify SDK and testkit. Run npm run local:setup.",
  );
  // The clockify-ts-sdk checkout that local:setup linked: a sibling, or the fetched .sdk/<pin>.
  const sdk = dirname(realpathSync(linked));
  const url = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  assert.ok(
    url,
    "Set CLOCKIFY_TEST_POSTGRES_URL to an isolated PostgreSQL 16 test database.",
  );
  const tarball = packWorkspace("@apet97/clockify-addon-sdk", temp);
  const creatorTarball = packWorkspace("create-clockify-addon", temp);
  const client = packPeer(sdk, temp, "wrapper");
  const testkit = packPeer(sdk, temp, "testkit");
  const runner = join(temp, "creator-runner");
  mkdirSync(runner);
  writeFileSync(join(runner, "package.json"), '{ "private": true }\n');
  execFileSync("npm", [...install, creatorTarball, tarball, client], {
    cwd: runner,
    stdio: "inherit",
  });
  // addon-sdk/tests/shapes.test.ts verifies each shape. Only this check reads them from the packed creator.
  for (const shape of readdirSync(join(root, "create-clockify-addon/shapes")))
    execFileSync(
      process.execPath,
      [
        join(
          runner,
          "node_modules/create-clockify-addon/bin/create-clockify-addon.mjs",
        ),
        join(runner, shape),
        "--shape",
        shape,
      ],
      { stdio: "inherit" },
    );
  const generate = join(runner, "generate.mjs");
  writeFileSync(
    generate,
    `import {generateFromSpec} from "create-clockify-addon";
    await generateFromSpec(JSON.parse(process.argv[2]));`,
  );
  const load = createRequire(generate);
  const { CLOCKIFY_WEBHOOK_EVENT_NAMES } = load(
    "@apet97/clockify115-sdk/webhook-events",
  );
  const events = CLOCKIFY_WEBHOOK_EVENT_NAMES.filter(
    (name) => ![...entryEvents, "NEW_INVOICE"].includes(name),
  );
  assert.equal(events.length, 44);
  // The events of one record stay together: a project with tables needs all of them.
  const records = Object.values(
    Object.groupBy(
      events,
      (name) =>
        /PROJECT|TASK|CLIENT|TAG|EXPENSE|ASSIGNMENT|USER_GROUP|ACTIVATED|TIME_OFF|APPROVAL_REQUEST/.exec(
          name,
        )?.[0] ?? name,
    ),
  );
  const shares = pairs.map(() => []);
  for (const names of records)
    shares.sort((a, b) => a.length - b.length)[0].push(...names);
  const waiting = pairs.map(([runtime, store], index) => ({
    ...{ runtime, store, events: shares[index], temp, generate, url },
    packages: { tarball, creatorTarball, client, testkit },
  }));
  const failed = [];
  const next = async () => {
    for (let one = waiting.shift(); one; one = waiting.shift())
      if (!(await verifiedAlone(one)))
        failed.push(`${one.runtime}+${one.store}`);
  };
  await Promise.all(Array.from({ length: atOnce }, next));
  assert.deepEqual(failed, [], "These projects failed. Their output is above.");
  assert.equal(shares.flat().length, events.length);
  console.log(
    "Signed requests exercised all 11 component types and 51 webhook events.",
  );
}

/** Check one project in a process of its own, and show its output when it ends. */
async function verifiedAlone(project) {
  const script = fileURLToPath(import.meta.url);
  const child = spawn(
    process.execPath,
    [script, "--project", JSON.stringify(project)],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const output = [];
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => output.push(chunk));
  const [code] = await once(child, "close");
  process.stdout.write(Buffer.concat(output));
  return code === 0;
}

/** Generate the project of one runtime and store from the packed packages, and run all that its author would run. */
async function verifyProject({
  runtime,
  store,
  events,
  temp,
  generate,
  url,
  packages: { tarball, creatorTarball, client, testkit },
}) {
  const tool = join(root, "../../tools/check-comments.mjs");
  const spec = fixture(runtime, store, events);
  const directory = join(temp, spec.key);
  const at = (file) => join(directory, file);
  const run = (cmd, args) =>
    execFileSync(cmd, args, {
      cwd: directory,
      stdio: "inherit",
      env: { ...process.env, CLOCKIFY_TEST_POSTGRES_URL: url },
    });
  execFileSync(
    process.execPath,
    [
      generate,
      JSON.stringify({
        directory,
        spec,
        sdkSpec: "file:" + tarball,
        clientSpec: "file:" + client,
        testkitSpec: "file:" + testkit,
        creatorSpec: "file:" + creatorTarball,
      }),
    ],
    { stdio: "inherit" },
  );
  run("npm", install);
  const installed = createRequire(at("package.json"));
  const specFile = JSON.parse(read(at("addon.spec.json")));
  assert.equal(
    installed.resolve("create-clockify-addon/addon.spec.schema.json"),
    realpathSync(at(specFile.$schema)),
  );
  for (const name of read(at("llms.txt")).trim().split("\n"))
    assert.ok(installed.resolve(name));
  const handler = await exerciseHandlers(at, spec);
  const generated = at("src/generated/addon.ts");
  const original = read(generated);
  writeFileSync(generated, "drift");
  const cli = (...args) =>
    run(process.execPath, [
      at("node_modules/create-clockify-addon/bin/create-clockify-addon.mjs"),
      ...args,
    ]);
  cli("--spec", "addon.spec.json");
  cli("--regenerate");
  assert.equal(read(generated), original);
  assert.equal(read(at("src/handlers/components.audit.ts")), handler);
  for (const file of readdirSync(at("src/generated")))
    assert.match(
      read(at("src/generated/" + file)),
      /^\/\/ Generated by create-clockify-addon --spec\. Do not edit\.\n/,
    );
  cli("--check");
  cli("--doctor");
  if (existsSync(tool)) {
    cpSync(at("src/generated"), at("owned"), { recursive: true });
    run("git", ["init", "--quiet"]);
    run("git", ["add", "src", "tests", "eslint.config.mjs", "owned"]);
    run(process.execPath, [tool, ".", "--all"]);
    rmSync(at("owned"), { recursive: true });
  }
  const before = store === "postgres" && (await postgresCheck(url));
  // Most handlers of the fixture are still generated stubs. npm run verify must fail on them, and each of its
  // other checks must pass.
  assert.throws(
    () =>
      execFileSync("npm", ["run", "verify"], {
        cwd: directory,
        stdio: "pipe",
        env: { ...process.env, CLOCKIFY_TEST_POSTGRES_URL: url },
      }),
    /its handler is still the generated stub/,
  );
  for (const script of ["verify:fast", "test", "lint", "format:check"])
    run("npm", ["run", script]);
  if (store === "postgres") {
    assert.deepEqual(await postgresCheck(url), before);
    console.log("PostgreSQL 16 temporary schema removed.");
  }
  if (spec.settings.actions) {
    const source = read(generated);
    const dispatch = 'startJob("backfill")';
    assert.ok(source.includes(dispatch));
    writeFileSync(generated, source.replace(dispatch, "() => ({ ok: true })"));
    assert.throws(
      () =>
        execFileSync("npm", ["test"], {
          cwd: directory,
          stdio: "pipe",
          env: { ...process.env, CLOCKIFY_TEST_POSTGRES_URL: url },
        }),
      "The generated test must fail when the settings action does not start its job.",
    );
    cli("--regenerate");
    assert.equal(read(generated), source);
  }
  if (runtime === "worker")
    await bundledWorker(
      verifyWrangler(directory, { name: spec.key }),
      spec,
      directory,
    );
  // The PostgreSQL project would write its tables into the shared schema of the test database.
  else if (store !== "postgres") await startedNode(directory, spec);
  console.log(`PASS ${runtime}+${store} from four packed packages.`);
}

const started = process.argv[1] === fileURLToPath(import.meta.url);
if (started && process.argv[2] === "--project")
  await verifyProject(JSON.parse(process.argv[3]));
else if (started) {
  const temp = mkdtempSync(join(tmpdir(), "clockify-addon-scaffolds-"));
  try {
    await verifySpecScaffolds(temp);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
