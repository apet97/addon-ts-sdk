import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { refuse, validateSpec } from "./schema.mjs";

const sdk = "@apet97/clockify-addon-sdk";
const client = "@apet97/clockify115-sdk";

function peer(name, directory) {
  for (const base of [
    resolve(directory, "package.json"),
    import.meta.url,
    resolve("package.json"),
  ]) {
    const load = createRequire(base);
    let file;
    try {
      file = load.resolve(name);
    } catch (error) {
      if (
        !["MODULE_NOT_FOUND", "ERR_PACKAGE_PATH_NOT_EXPORTED"].includes(
          error.code,
        )
      )
        throw error;
      continue;
    }
    return load(file);
  }
  const local = createRequire(import.meta.url);
  if (
    name.startsWith(sdk + "/") &&
    existsSync(new URL("../../package.json", import.meta.url)) &&
    local("../../package.json").name === "clockify-addon-ts-monorepo"
  )
    return local("tsx/cjs/api").require(
      "../../addon-sdk/src/" + name.slice(sdk.length + 1),
      import.meta.url,
    );
  refuse(
    "E_SPEC_PEER",
    name,
    `Install a build of ${name.split("/").slice(0, 2).join("/")} that exports this module.`,
  );
}

export function checkOperation(row, accepted, slot) {
  const { operation, addonScope } = row;
  if (addonScope.status === "unreachable")
    refuse(
      "E_OPERATION_UNREACHABLE",
      operation,
      `${slot} cannot use this operation. ${addonScope.reason}`,
    );
  if (addonScope.status === "unverified" && !accepted.has(operation))
    refuse(
      "E_OPERATION_UNVERIFIED",
      operation,
      `${slot} needs explicit consent in acceptUnverifiedOperations.`,
    );
}

function policy(spec, slots, operations) {
  const catalog = new Map(operations.map((row) => [row.operation, row]));
  const accepted = new Set(spec.acceptUnverifiedOperations);
  for (const operation of accepted)
    if (catalog.get(operation)?.addonScope.status !== "unverified")
      refuse(
        "E_OPTIN_INVALID",
        operation,
        "Only unverified operations can be listed in acceptUnverifiedOperations.",
      );
  const required = new Map();
  for (const { id, uses } of slots) {
    for (const operation of uses) {
      const row = catalog.get(operation);
      if (!row)
        refuse(
          "E_OPERATION_UNKNOWN",
          operation,
          `${id} names an operation outside the Clockify catalog.`,
        );
      if (row.service === "audit")
        refuse(
          "E_AUDIT_BRIDGE",
          operation,
          `${id} cannot use the audit service through the add-on bridge.`,
        );
      checkOperation(row, accepted, id);
      if ("scope" in row.addonScope)
        required.set(row.addonScope.scope, operation);
    }
  }
  const scopes = [...required.keys()].sort();
  if (spec.scopes) {
    const missing = scopes
      .filter((scope) => !spec.scopes.includes(scope))
      .map((scope) => `${scope} (${required.get(scope)})`);
    const unused = spec.scopes.filter((scope) => !required.has(scope));
    if (missing.length)
      refuse(
        "E_SCOPE_MISSING",
        missing.join(", "),
        "Declare every required scope." +
          (unused.length ? ` E_SCOPE_UNUSED ${unused.join(", ")}.` : ""),
      );
    if (unused.length)
      refuse(
        "E_SCOPE_UNUSED",
        unused.join(", "),
        "Remove scopes that no handler uses.",
      );
  }
  return scopes;
}

function jobOptions(id, job, { defineJobStates, STANDARD_JOB_STATES: preset }) {
  const {
    uses,
    concurrency,
    kind,
    oneOpenPerWorkspace: limit,
    ...custom
  } = job;
  const options = { id, uses, concurrency, kind };
  if (!custom.moves && limit === undefined && (!kind || kind === "run"))
    return options;
  const fail = (reason) => refuse("E_JOB_STATES", "jobs." + id, reason);
  const slot = limit && typeof limit === "object" && "job" in limit;
  if (
    (slot && limit.job !== id) ||
    (limit !== undefined &&
      concurrency &&
      !(concurrency === "one-per-job"
        ? slot
        : limit === (concurrency === "one-per-workspace")))
  )
    fail(`${concurrency ?? id} conflicts with oneOpenPerWorkspace.`);
  const table = custom.moves
    ? { states: Object.keys(custom.moves), ...custom }
    : { ...preset, kinds: { [kind ?? "run"]: preset.kinds.run } };
  if (kind && !Object.hasOwn(table.kinds, kind))
    fail(`Unknown job kind ${kind}.`);
  try {
    options.states = defineJobStates({
      ...table,
      oneOpenPerWorkspace:
        limit ??
        (concurrency === "one-per-job"
          ? { job: id }
          : concurrency === "one-per-workspace"),
    });
  } catch (error) {
    fail(error.message);
  }
  return options;
}

function map(items, build) {
  return (
    items &&
    Object.fromEntries(
      Object.entries(items).map(([id, item]) => [id, build(id, item)]),
    )
  );
}

function managed(settings) {
  const fields = (items) =>
    items?.map((field) => ({ accessLevel: "ADMINS", ...field }));
  return {
    kind: "managed",
    tabs: settings.tabs.map((tab) => ({
      ...tab,
      settings: fields(tab.settings),
      groups: tab.groups?.map((group) => ({
        ...group,
        settings: fields(group.settings),
      })),
    })),
  };
}

function declarations(spec, directory) {
  const slots = [];
  const deliveries = [];
  const filenames = new Set();
  const paths = new Map();
  const jobs = spec.jobs && peer(sdk + "/jobs", directory);
  const events =
    spec.webhooks &&
    new Set(
      peer(client + "/webhook-events", directory).CLOCKIFY_WEBHOOK_EVENT_NAMES,
    );
  function slot(type, id, input) {
    const filename = id.toLowerCase();
    if (filenames.has(filename))
      refuse(
        "E_SPEC_SCHEMA",
        id,
        "Handler file names must be distinct even on case-insensitive systems.",
      );
    filenames.add(filename);
    const { start, ...options } = input;
    if (start && !Object.hasOwn(spec.jobs ?? {}, start))
      refuse("E_JOB_STATES", id, `Unknown job ${start}.`);
    const handler = () => {};
    const descriptor =
      id === "lifecycle.deleted"
        ? handler
        : {
            ...options,
            [type === "Job" ? "run" : "handler"]: handler,
            ...(input.mode === "once" && { key: handler }),
          };
    slots.push({ type, id, uses: input.uses ?? [], start, descriptor });
    return descriptor;
  }
  function routes(parent, prefix = "") {
    return {
      actions: map(parent.actions, (id, item) =>
        slot("Action", prefix + "actions." + id, item),
      ),
      views: map(parent.views, (id, item) =>
        slot("View", prefix + "views." + id, item),
      ),
    };
  }
  const hooks = Object.fromEntries(
    Object.entries(spec.lifecycle ?? {}).map(([name, item]) => [
      "on" + name[0].toUpperCase() + name.slice(1),
      slot("Lifecycle", "lifecycle." + name, item),
    ]),
  );
  const bindings = {
    ...hooks,
    ...routes(spec),
    components: map(spec.components, (id, item) =>
      slot("Component", "components." + id, {
        ...item,
        ...routes(item, `components.${id}.`),
      }),
    ),
    webhooks: map(spec.webhooks, (id, item) => {
      for (const event of [item.events].flat()) {
        if (!events.has(event))
          refuse(
            "E_WEBHOOK_EVENT_UNKNOWN",
            event,
            `webhooks.${id} needs an event from the installed catalog.`,
          );
        const path =
          item.path ?? "/webhooks/" + event.toLowerCase().replaceAll("_", "-");
        if (paths.has(path) && paths.get(path) !== id)
          refuse(
            "E_SPEC_SCHEMA",
            "POST " + path,
            `webhooks.${id} conflicts with webhooks.${paths.get(path)}.`,
          );
        paths.set(path, id);
        deliveries.push({ event, path, once: item.mode === "once" });
      }
      return slot("Webhook", "webhooks." + id, item);
    }),
    settings:
      spec.settings &&
      (spec.settings.kind === "hosted"
        ? slot("Component", "settings", {
            ...spec.settings,
            ...routes(spec.settings, "settings."),
          })
        : managed(spec.settings)),
    jobs: map(spec.jobs, (id, item) =>
      slot("Job", "jobs." + id, jobOptions(id, item, jobs)),
    ),
  };
  return { bindings, slots, deliveries };
}

export function compileSpec(spec, { directory = ".", operations } = {}) {
  validateSpec(spec);
  const {
    runtime,
    store,
    key,
    name,
    schemaVersion,
    minimalSubscriptionPlan,
    iconPath,
    description,
    acceptUnverifiedOperations,
    migrations,
  } = spec;
  if (
    !(
      runtime === "node" ? ["memory", "sqlite", "postgres"] : ["memory", "d1"]
    ).includes(store)
  )
    refuse(
      "E_STORE_RUNTIME",
      `${runtime} + ${store}`,
      "The runtime cannot open this store.",
    );
  if (
    store === "memory" &&
    (Object.keys(spec.jobs ?? {}).length || migrations?.length)
  )
    refuse(
      "E_JOBS_MEMORY",
      migrations?.length ? "migrations" : "jobs",
      "Use a SQL store instead of memory.",
    );
  const versions = new Set();
  for (const { version, statements } of migrations ?? []) {
    if (versions.has(version))
      refuse(
        "E_SPEC_SCHEMA",
        `migrations.${version}`,
        "Duplicate migration version.",
      );
    versions.add(version);
    const { sql, translatePostgresPlaceholders } = peer(
      sdk + "/stores/sql",
      directory,
    );
    for (const [index, statement] of statements.entries()) {
      const text =
        typeof statement === "string"
          ? statement
          : (statement.sql ?? statement[store]);
      try {
        sql(text);
        if (store === "postgres") translatePostgresPlaceholders(text);
      } catch (error) {
        refuse(
          "E_SPEC_SCHEMA",
          `migrations.${version}.statements[${index}]`,
          error.message,
        );
      }
    }
  }
  const { bindings, slots, deliveries } = declarations(spec, directory);
  const catalog =
    operations ??
    peer(client + "/addon-scopes", directory).ADDON_SCOPE_OPERATIONS;
  const scopes = policy(spec, slots, catalog);
  const metadata = {
    key,
    name,
    description,
    iconPath,
    schemaVersion,
    minimalSubscriptionPlan,
    runtime,
    store,
    scopes,
    acceptUnverifiedOperations,
  };
  const { defineAddon } = peer(sdk + "/define", directory);
  try {
    const { manifest } = defineAddon({
      ...metadata,
      ...bindings,
      migrations,
    }).compile({ operations: catalog });
    metadata.schemaVersion = manifest.schemaVersion;
    metadata.minimalSubscriptionPlan = manifest.minimalSubscriptionPlan;
    return { spec, manifest, metadata, bindings, slots, deliveries };
  } catch (error) {
    refuse("E_SPEC_SCHEMA", key, error.message);
  }
}
