import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { relative, resolve, sep } from "node:path";
import { refuse, validateSpec } from "./schema.mjs";

export const sdk = "@apet97/clockify-addon-sdk";
export const client = "@apet97/clockify115-sdk";
export const actionsScript = "/assets/actions.js";
export const pageStyle = "/assets/page.css";
const iconAsset = "/icon.svg";
export const targets = {
  node: ["memory", "sqlite", "postgres"],
  worker: ["memory", "d1"],
};

export function peer(name, directory) {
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
    every,
    kind,
    oneOpenPerWorkspace: limit,
    ...custom
  } = job;
  const options = { id, uses, concurrency, every, kind };
  if (!custom.moves && (!kind || kind === "run")) return options;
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
  if (concurrency && concurrency !== "parallel")
    for (const [name, { running }] of Object.entries(options.states.kinds))
      if (!options.states.open.includes(running))
        fail(
          `${concurrency} limits only open states. Add ${running} of kind ${name} to open.`,
        );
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
    items?.map((field) => ({
      accessLevel: "ADMINS",
      ...((field.type === "TXT" || field.type === "LINK") && { value: "" }),
      ...field,
    }));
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

function startKind(id, job, table) {
  const names = Object.keys(table.kinds);
  const name = job.kind ?? names[0];
  const kind = table.kinds[name];
  if (!kind.from.includes(table.initial)) {
    const eligible = names.find((item) =>
      table.kinds[item].from.includes(table.initial),
    );
    refuse(
      "E_JOB_STATES",
      id,
      `A started job begins in ${table.initial}. Kind ${name} cannot start there.` +
        (eligible ? ` Set jobs.${job.id}.kind to ${eligible}.` : ""),
    );
  }
  return kind;
}

function declarations(spec, directory) {
  const slots = [];
  const filenames = new Set();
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
    if (filename.endsWith(".d"))
      refuse(
        "E_SPEC_SCHEMA",
        id,
        "TypeScript reads a file named *.d.ts as a declaration. Choose another ID.",
      );
    filenames.add(filename);
    const { start, ...options } = input;
    if (start !== undefined && !Object.hasOwn(spec.jobs ?? {}, start))
      refuse("E_JOB_STATES", id, `Unknown job ${start}.`);
    if (start !== undefined && options.uses)
      refuse(
        "E_SPEC_SCHEMA",
        id + ".uses",
        "An action with start runs generated code only. Declare uses on the job.",
      );
    const handler = () => {};
    const descriptor =
      id === "lifecycle.deleted" || type === "LinkSubmit"
        ? handler
        : {
            ...options,
            [type === "Job" ? "run" : "handler"]: handler,
            ...(input.mode === "once" && { key: handler }),
          };
    slots.push({
      type,
      id,
      uses: input.uses ?? [],
      start,
      handler,
      descriptor,
    });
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
      for (const event of [item.events].flat())
        if (!events.has(event))
          refuse(
            "E_WEBHOOK_EVENT_UNKNOWN",
            event,
            `webhooks.${id} needs an event from the installed catalog.`,
          );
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
    links: map(spec.links, (id, { submit, ...item }) => {
      if (item.feed && submit)
        refuse(
          "E_SPEC_SCHEMA",
          `links.${id}.submit`,
          "A feed link only answers GET; remove submit.",
        );
      return slot("Link", "links." + id, {
        ...item,
        ...(!item.feed && { scriptPath: actionsScript, stylePath: pageStyle }),
        ...(submit && {
          submit: slot("LinkSubmit", `links.${id}.submit`, { uses: item.uses }),
        }),
      });
    }),
  };
  for (const item of slots)
    if (item.start !== undefined) {
      const job = bindings.jobs[item.start];
      item.start = {
        job: item.start,
        succeeded: startKind(
          item.id,
          job,
          job.states ?? jobs.STANDARD_JOB_STATES,
        ).succeeded,
      };
    }
  return { bindings, slots };
}

function readIcon(directory, file, source = directory) {
  const [path, beside] = [directory, source].map((base) => {
    const root = resolve(base);
    const candidate = resolve(root, file);
    if (!candidate.startsWith(root + sep))
      refuse("E_SPEC_SCHEMA", "icon", "Keep the icon file inside the project.");
    return candidate;
  });
  const found = [path, beside].find((candidate) =>
    statSync(candidate, { throwIfNoEntry: false })?.isFile(),
  );
  if (!found) refuse("E_SPEC_SCHEMA", "icon", `Add ${file} to the project.`);
  const body = readFileSync(found, "utf8");
  if (!/<svg[\s>]/.test(body))
    refuse("E_SPEC_SCHEMA", "icon", `Use an SVG image in ${file}.`);
  return {
    file: relative(resolve(directory), path).split(sep).join("/"),
    body,
  };
}

const identifier = /^[A-Za-z_$][\w$]*$/;
const MAX_LISTED = 8;

/** The parameter names of one part of an operation's input, required ones first, optional ones marked with `?`. */
function parameters(schema, skip = []) {
  const required = new Set(schema?.required ?? []);
  const names = Object.keys(schema?.properties ?? {})
    .filter((name) => !skip.includes(name))
    .sort((a, b) => Number(required.has(b)) - Number(required.has(a)));
  const shown = names
    .slice(0, MAX_LISTED)
    .map(
      (name) =>
        (identifier.test(name) ? name : JSON.stringify(name)) +
        (required.has(name) ? "" : "?"),
    );
  return names.length > MAX_LISTED ? [...shown, "…"] : shown;
}

/**
 * How a handler calls each operation in its `uses` list on `ctx.clockify`: the parameter names, flat in one object,
 * without `workspaceId`. The handler stubs show it, so a handler needs no search through the SDK's type files.
 */
function callSheet(names, directory) {
  let find;
  try {
    ({ findOperation: find } = peer(client + "/operations", directory));
  } catch {
    return {};
  }
  const calls = {};
  for (const name of new Set(names)) {
    const operation = find(name);
    if (!operation) continue;
    const { path, query, body } = operation.input?.properties ?? {};
    const fields = [...parameters(path, ["workspaceId"]), ...parameters(query)];
    if (body)
      fields.push(
        body.type === "array"
          ? "body: [ … ]"
          : body.properties
            ? `body: { ${parameters(body).join(", ")} }`
            : "body",
      );
    const call = `${name}(${fields.length ? `{ ${fields.join(", ")} }` : ""})`;
    // A PUT replaces the record, and Clockify refuses one that leaves out a field it needs (a tag
    // without its name), so the stub shows the update helper as the way to build the body.
    calls[name] = operation.replacedBy
      ? `${name}({ ${fields
          .filter((field) => !field.startsWith("body"))
          .concat(`body: ${operation.replacedBy}.body(current, { ...changes })`)
          .join(", ")} })
//     A PUT replaces the whole record: read it first (current) and build the body with
//     ${operation.replacedBy} from "${client}/updates", so the fields you do not change keep their values.
//     The body alone, ${call.slice(name.length + 1, -1)}, sends only what you list.`
      : call;
  }
  return calls;
}

/** source is the folder of the spec file. A first generation copies the icon from there. */
export function compileSpec(
  input,
  { directory = ".", operations, source } = {},
) {
  let spec;
  try {
    spec = JSON.parse(JSON.stringify(input));
  } catch {
    refuse("E_SPEC_SCHEMA", "$", "Supply the spec as JSON data.");
  }
  validateSpec(spec);
  const {
    runtime,
    store,
    key,
    name,
    schemaVersion,
    minimalSubscriptionPlan,
    description,
    acceptUnverifiedOperations,
    migrations,
  } = spec;
  const iconPath = spec.iconPath ?? (spec.icon && iconAsset);
  const icon = spec.icon && {
    path: iconPath,
    ...readIcon(directory, spec.icon, source),
  };
  if (!targets[runtime].includes(store))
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
  const { bindings, slots } = declarations(spec, directory);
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
  const paged =
    Object.keys({ ...spec.components, ...spec.links }).length > 0 ||
    spec.settings?.kind === "hosted";
  const assets = {
    ...(paged && {
      [actionsScript]: { type: "module", body: "export {};" },
      [pageStyle]: { type: "style", body: "" },
    }),
    ...(icon && { [icon.path]: { type: "svg", body: icon.body } }),
  };
  let plan;
  try {
    plan = defineAddon({
      ...metadata,
      ...bindings,
      migrations,
      assets,
    }).compile({ operations: catalog });
  } catch (error) {
    refuse("E_SPEC_SCHEMA", key, error.message);
  }
  const { manifest, pages, subscriptions } = plan;
  const byHandler = new Map(slots.map((item) => [item.handler, item]));
  const owners = new Map();
  for (const { spec: page, path, method, admin, subroute } of pages) {
    const item = byHandler.get(page.handler);
    if (subroute) item.route = { path, method, admin };
    else owners.set(item.id, path);
  }
  const actions = {};
  for (const { id, route } of slots) {
    const [, owner, label] = /^(.+)\.actions\.([^.]+)$/.exec(id) ?? [];
    // A button cannot fill in a path parameter, so such an action gets none.
    if (owners.has(owner) && !route.path.includes("/:"))
      (actions[owners.get(owner)] ??= []).push([
        label[0].toUpperCase() + label.slice(1).replace(/[-_]+/g, " "),
        route.path,
      ]);
  }
  const deliveries = subscriptions.map(({ event, path, spec: hook }) => ({
    event,
    path,
    once: hook.mode === "once",
  }));
  metadata.schemaVersion = manifest.schemaVersion;
  metadata.minimalSubscriptionPlan = manifest.minimalSubscriptionPlan;
  return {
    calls: callSheet(
      slots.flatMap((slot) => slot.uses ?? []),
      directory,
    ),
    spec,
    manifest,
    metadata,
    bindings,
    slots,
    schedules: Object.keys(spec.jobs ?? {}).filter((id) => spec.jobs[id].every),
    deliveries,
    ...(paged && { actions }),
    ...(icon && { icon }),
  };
}
