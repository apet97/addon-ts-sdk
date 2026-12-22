import { mkdtemp, readFile, rm, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ADDON_SCOPE_OPERATIONS as operations } from "@apet97/clockify115-sdk/addon-scopes";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES as events } from "@apet97/clockify115-sdk/webhook-events";
import { decodeWebhookPayload } from "@apet97/clockify115-sdk/webhook-codecs";
import {
  checkOperation,
  compileSpec,
} from "../create-clockify-addon/src/compile.mjs";
import {
  checkGeneratedAddon,
  doctorAddonSpec,
  generateFromSpec,
  AddonSpecError,
} from "../create-clockify-addon/src/index.mjs";
import { webhookExample } from "../create-clockify-addon/src/webhook-example.mjs";
import schema from "../create-clockify-addon/addon.spec.schema.json" with { type: "json" };
import manifest from "../addon-sdk/schemas/clockify-manifests/1.6.json" with { type: "json" };

const base = {
  specVersion: 2,
  key: "proof",
  name: "Proof",
  runtime: "node",
  store: "sqlite",
};
const compile = (patch) => compileSpec({ ...base, ...patch }).manifest;

function observed(run) {
  try {
    run();
    return "accepted";
  } catch (error) {
    if (!(error instanceof AddonSpecError)) throw error;
    return error.code;
  }
}

function reject(r, name, item, patch, code, detail) {
  try {
    compile(patch);
    r.equal(name, [item], "accepted", code);
  } catch (error) {
    if (!(error instanceof AddonSpecError)) throw error;
    r.equal(name, [item], error.code, code);
    if (detail)
      r.equal(
        "diagnostic names the item",
        [item],
        error.message.includes(detail),
        true,
      );
  }
}

function policies(r) {
  const known = [];
  for (const row of operations) {
    const { operation, addonScope: scope } = row;
    const spec = { actions: { call: { uses: [operation] } } };
    const opt = { ...spec, acceptUnverifiedOperations: [operation] };
    r.count(scope.status);
    if (scope.status === "unverified") {
      for (const accepted of [[], [operation]]) {
        r.equal(
          "unverified operations require explicit opt-in",
          [operation, JSON.stringify(accepted)],
          observed(() => checkOperation(row, new Set(accepted), "call")),
          accepted.length ? "accepted" : "E_OPERATION_UNVERIFIED",
        );
      }
      if (row.service !== "audit") {
        reject(
          r,
          "experimental operations fail closed",
          operation,
          spec,
          "E_OPERATION_UNVERIFIED",
          operation,
        );
        r.equal(
          "opt-in invents no scope",
          [operation],
          compile(opt).scopes,
          [],
        );
        r.count("bridgeOptIns");
      }
    } else {
      reject(
        r,
        "opt-in cannot change evidence",
        operation,
        opt,
        "E_OPTIN_INVALID",
        operation,
      );
    }
    if (row.service === "audit") {
      for (const input of [spec, opt])
        reject(
          r,
          "audit never crosses the bridge",
          operation,
          input,
          "E_AUDIT_BRIDGE",
          operation,
        );
      r.count("audit");
    }
    if (scope.status === "unreachable")
      reject(
        r,
        "unreachable operations cannot compile",
        operation,
        spec,
        "E_OPERATION_UNREACHABLE",
        operation,
      );
    if ("scope" in scope) {
      known.push(operation);
      r.equal(
        "every verified operation derives its scope",
        [operation],
        compile(spec).scopes,
        [scope.scope],
      );
      reject(
        r,
        "missing scope identifies the dependent operation",
        operation,
        { ...spec, scopes: [] },
        "E_SCOPE_MISSING",
        `${scope.scope} (${operation})`,
      );
    }
  }
  const scopes = [...manifest.definitions.scope.enum].sort();
  r.bounds.scopes = scopes.length;
  const all = {
    actions: { one: { uses: known }, two: { uses: [...known].reverse() } },
  };
  for (const spec of [all, { ...all, scopes: [...scopes].reverse() }])
    r.equal(
      "scope unions are exact, sorted and unique",
      ["all operations twice"],
      compile(spec).scopes,
      scopes,
    );
  for (const scope of scopes)
    reject(
      r,
      "unused scopes are refused",
      scope,
      { scopes: [scope] },
      "E_SCOPE_UNUSED",
      scope,
    );
  reject(
    r,
    "unknown operations fail closed",
    "unknown",
    { views: { unknown: { uses: ["bad.missing"] } } },
    "E_OPERATION_UNKNOWN",
    "bad.missing",
  );
  r.equal(
    "catalog coverage",
    ["installed scope map"],
    [
      operations.length,
      r.bounds.recorded,
      r.bounds.unreachable,
      r.bounds.unverified,
      r.bounds.audit,
      r.bounds.bridgeOptIns,
      scopes.length,
    ],
    [175, 148, 22, 5, 1, 4, 30],
  );
}

function targets(r) {
  const valid = [
    "node+memory",
    "node+sqlite",
    "node+postgres",
    "worker+memory",
    "worker+d1",
  ];
  const jobs = { backfill: { concurrency: "one-per-job" } };
  const migrations = [{ version: 1, statements: ["SELECT 1"] }];
  for (const runtime of ["node", "worker"])
    for (const store of ["memory", "sqlite", "postgres", "d1"]) {
      const pair = runtime + "+" + store;
      const allowed = valid.includes(pair);
      r.count(allowed ? "validPairs" : "invalidPairs");
      for (const extra of [{}, { jobs }, { migrations }]) {
        const expected = !allowed
          ? "E_STORE_RUNTIME"
          : store === "memory" && Object.keys(extra).length
            ? "E_JOBS_MEMORY"
            : "accepted";
        r.equal(
          "runtime and storage compatibility",
          [pair, ...Object.keys(extra)],
          observed(() => compile({ runtime, store, ...extra })),
          expected,
        );
      }
    }
  const idle = {
    initial: "idle",
    open: ["busy"],
    moves: { idle: ["busy"], busy: ["idle"] },
    kinds: {
      go: {
        from: ["idle"],
        running: "busy",
        succeeded: "idle",
        failed: "idle",
        interrupted: "idle",
      },
    },
  };
  for (const [concurrency, oneOpenPerWorkspace] of [
    ["parallel", false],
    ["one-per-workspace", true],
    ["one-per-job", { job: "sync" }],
  ]) {
    r.equal(
      "custom tables preserve matching concurrency",
      [concurrency],
      observed(() =>
        compile({
          jobs: { sync: { ...idle, concurrency, oneOpenPerWorkspace } },
        }),
      ),
      "accepted",
    );
    reject(
      r,
      "conflicting concurrency fails",
      concurrency,
      {
        jobs: {
          sync: {
            ...idle,
            concurrency,
            oneOpenPerWorkspace: !oneOpenPerWorkspace,
          },
        },
      },
      "E_JOB_STATES",
      "sync",
    );
  }
  for (const concurrency of ["parallel", "one-per-workspace", "one-per-job"])
    r.equal(
      "limited concurrency counts the running state as open",
      [concurrency],
      observed(() =>
        compile({ jobs: { sync: { ...idle, open: [], concurrency } } }),
      ),
      concurrency === "parallel" ? "accepted" : "E_JOB_STATES",
    );
  const done = { running: "busy", succeeded: "done", failed: "done" };
  const twice = {
    initial: "idle",
    open: ["busy"],
    moves: { idle: ["busy"], busy: ["done"], done: ["busy"] },
    kinds: {
      repeat: { ...done, from: ["done"], interrupted: "done" },
      begin: { ...done, from: ["idle"], interrupted: "done" },
    },
  };
  for (const [kind, expected] of [
    [undefined, "E_JOB_STATES"],
    ["begin", "accepted"],
  ])
    r.equal(
      "a started kind can leave the initial state",
      [String(kind)],
      observed(() =>
        compile({
          actions: { run: { start: "sync" } },
          jobs: { sync: { ...twice, kind } },
        }),
      ),
      expected,
    );
  for (const change of [
    { initial: "missing" },
    { initial: "busy" },
    { open: ["gone"] },
    { moves: { ...idle.moves, busy: [] } },
    { kinds: {} },
    { states: ["idle"] },
    { kind: "absent" },
    { oneOpenPerWorkspace: { job: "other" } },
  ])
    reject(
      r,
      "invalid state tables fail",
      JSON.stringify(change),
      { jobs: { sync: { ...idle, ...change } } },
      "E_JOB_STATES",
      "sync",
    );
}

function surface(r) {
  const types = manifest.definitions.component.properties.type.enum;
  const fields = manifest.definitions.setting.properties.type.enum;
  for (const [name, actual, expected] of [
    ["components", schema.definitions.component.properties.type.enum, types],
    ["settings", schema.definitions.setting.properties.type.enum, fields],
    [
      "events",
      schema.definitions.event.enum,
      manifest.definitions.webhook.properties.event.enum,
    ],
    ["installed event catalog", events, schema.definitions.event.enum],
  ])
    r.equal(
      "spec matches the manifest and installed peer",
      [name],
      [...actual].sort(),
      [...expected].sort(),
    );
  for (const [path, patch] of [
    ["/manifest", { views: { list: { path: "/manifest" } } }],
    [
      "/lifecycle/installed",
      { actions: { save: { path: "/lifecycle/installed" } } },
    ],
    [
      "/components/page",
      {
        components: { page: { type: "sidebar" } },
        views: { data: { path: "/components/page" } },
      },
    ],
    [
      "/webhooks/new-tag",
      {
        webhooks: { tag: { events: "NEW_TAG" } },
        actions: { post: { path: "/webhooks/new-tag" } },
      },
    ],
  ])
    reject(
      r,
      "route collisions fail before writing",
      path,
      patch,
      "E_SPEC_SCHEMA",
      path,
    );
  for (const type of types) {
    const widget = type === "widget";
    const row = { type, ...(widget && { width: 12, height: 25 }) };
    r.equal(
      "component type, default label and path",
      [type],
      compile({ components: { main: row } }).components,
      [
        {
          ...row,
          path: "/components/main",
          label: base.name,
          accessLevel: "EVERYONE",
        },
      ],
    );
    for (const key of ["width", "height"])
      reject(
        r,
        "only widgets accept integer dimensions",
        type + "." + key,
        { components: { main: { type, [key]: widget ? 1.5 : 1 } } },
        "E_SPEC_SCHEMA",
        key,
      );
  }
  reject(
    r,
    "one sidebar",
    "two",
    { components: { a: { type: "sidebar" }, b: { type: "sidebar" } } },
    "E_SPEC_SCHEMA",
    "sidebar",
  );
  for (const event of events) {
    // A split names the first part of the entry. The second part comes with its own event.
    const second = event === "TIME_ENTRY_SPLIT" ? ["NEW_TIME_ENTRY"] : [];
    if (second.length)
      reject(
        r,
        "a split needs the event of its second part",
        event,
        { webhooks: { listen: { events: event } } },
        "E_SPLIT_WITHOUT_NEW_ENTRY",
        "NEW_TIME_ENTRY",
      );
    r.equal(
      "each event has a canonical default path",
      [event],
      compile({
        webhooks: { listen: { events: [event, ...second] } },
      }).webhooks.slice(0, 1),
      [
        {
          event,
          path: "/webhooks/" + event.toLowerCase().replaceAll("_", "-"),
        },
      ],
    );
    r.equal(
      "each generated example passes the installed decoder",
      [event],
      decodeWebhookPayload(event, webhookExample(event, "W"), {
        workspaceId: "W",
      }).ok,
      true,
    );
  }
  const first = { events: events.slice(0, 20), mode: "once" };
  r.equal(
    "twenty subscriptions fit",
    ["one handler"],
    compile({ webhooks: { first } }).webhooks.length,
    20,
  );
  reject(
    r,
    "subscriptions count events across handlers",
    "21",
    { webhooks: { first, extra: { events: events[20] } } },
    "E_SPEC_SCHEMA",
    "20",
  );
  reject(
    r,
    "unknown events fail",
    "unlisted",
    { webhooks: { bad: { events: ["NOT_AN_EVENT"] } } },
    "E_WEBHOOK_EVENT_UNKNOWN",
    "NOT_AN_EVENT",
  );
  reject(
    r,
    "post-delete hook has no operations",
    "deleted",
    { lifecycle: { deleted: { uses: [] } } },
    "E_HANDLER_DELETE_CLOCKIFY",
    "deleted.uses",
  );
  reject(
    r,
    "installation hook has no operations",
    "installed",
    { lifecycle: { installed: { uses: ["workspaces.get"] } } },
    "E_HANDLER_INSTALL_CLOCKIFY",
    "installed.uses",
  );
  const settings = fields.map((type) => ({
    id: type,
    name: type,
    type,
    value:
      type === "CHECKBOX"
        ? true
        : type === "NUMBER"
          ? 2
          : type.endsWith("MULTIPLE")
            ? ["x"]
            : "x",
    ...(type.startsWith("DROPDOWN") && { allowedValues: ["x"] }),
  }));
  const tab = {
    id: "main",
    name: "Main",
    header: "Settings",
    groups: [
      { id: "fields", title: "Fields", header: { title: "Choices" }, settings },
    ],
  };
  const [group] = compile({ settings: { tabs: [tab] } }).settings.tabs[0]
    .groups;
  r.equal(
    "managed setting types, headers and defaults",
    ["grouped fields"],
    group,
    {
      ...tab.groups[0],
      settings: settings.map((s) => ({ ...s, accessLevel: "ADMINS" })),
    },
  );
  r.equal(
    "hosted settings use a path",
    ["hosted"],
    compile({ settings: { kind: "hosted" } }).settings,
    "/settings",
  );
  Object.assign(r.bounds, {
    components: types.length,
    events: events.length,
    settings: settings.length,
  });
  r.equal(
    "manifest coverage",
    ["components", "events", "settings"],
    [types.length, events.length, settings.length],
    [11, 51, 8],
  );
}

async function regeneration(r) {
  const directory = await mkdtemp(join(tmpdir(), "spec-formal-"));
  const opts = {
    directory,
    spec: { ...base, actions: { refresh: { uses: ["workspaces.get"] } } },
  };
  const file = join(directory, "src/handlers/actions.refresh.ts");
  const generated = join(directory, "src/generated/addon.ts");
  const read = (path) => readFile(path, "utf8");
  async function diagnostic(check, expected) {
    const name =
      check === doctorAddonSpec
        ? "doctor reports handler mismatches"
        : expected === "E_GENERATED_DRIFT"
          ? "check detects generated drift"
          : "check reports handler mismatches";
    try {
      await check({ directory });
      r.equal(name, [expected], "accepted", expected);
    } catch (error) {
      if (!(error instanceof AddonSpecError)) throw error;
      r.equal(name, [expected], error.code, expected);
    }
  }
  try {
    await generateFromSpec(opts);
    const original = await read(generated);
    const custom = "export default () => 42;\n";
    await writeFile(file, custom);
    await checkGeneratedAddon({ directory });
    await writeFile(generated, "drift");
    await diagnostic(checkGeneratedAddon, "E_GENERATED_DRIFT");
    r.equal("check is read-only", ["drift"], await read(generated), "drift");
    await diagnosticInvalidSpec();
    await generateFromSpec({ directory });
    r.equal(
      "regenerate restores generated code",
      ["drift", "regenerate"],
      await read(generated),
      original,
    );
    r.equal(
      "regenerate keeps user code",
      ["edit", "regenerate"],
      await read(file),
      custom,
    );
    await unlink(file);
    for (const check of [doctorAddonSpec, checkGeneratedAddon])
      await diagnostic(check, "E_MISSING_HANDLER");
    await generateFromSpec({ directory });
    await checkGeneratedAddon({ directory });
    await generateFromSpec({ directory, spec: base });
    for (const check of [doctorAddonSpec, checkGeneratedAddon])
      await diagnostic(check, "E_UNUSED_HANDLER");
    await unlink(file);
    await generateFromSpec({
      directory,
      spec: {
        ...base,
        jobs: { backfill: {} },
        actions: { start: { start: "backfill" } },
      },
    });
    r.equal(
      "a start action binds the generated job start",
      ["start"],
      [
        (await read(generated)).includes('handler: startJob("backfill")'),
        (await doctorAddonSpec({ directory })).handlers.includes(
          "src/handlers/actions.start.ts",
        ),
      ],
      [true, false],
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  async function diagnosticInvalidSpec() {
    try {
      await generateFromSpec({
        ...opts,
        spec: { ...opts.spec, unknown: true },
      });
      r.equal(
        "invalid regeneration is read-only",
        ["unknown"],
        "accepted",
        "E_SPEC_SCHEMA",
      );
    } catch (error) {
      if (!(error instanceof AddonSpecError)) throw error;
      r.equal(
        "invalid regeneration is read-only",
        ["unknown"],
        [error.code, await read(generated)],
        ["E_SPEC_SCHEMA", "drift"],
      );
    }
  }
}

export async function run(r) {
  policies(r);
  targets(r);
  surface(r);
  await regeneration(r);
}
