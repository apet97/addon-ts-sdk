import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { checkDecisions, checkPlatform, checkQuestions } from "./decisions.mjs";
import { checkWebhookEvents } from "./events.mjs";
import { expenseNote } from "./expense-units.mjs";
import { personNote } from "./person-status.mjs";
import { replacingOperations, updateNote } from "./partial-updates.mjs";
import { locate } from "./project-tools.mjs";
import { refuse, validateSpec } from "./schema.mjs";
import { createdTables, stoppedByRows } from "./stored-tables.mjs";
import { unnamedNote, unnamedOperations } from "./unnamed-records.mjs";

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
  const found = locate(name, directory);
  if (found) return found.load(found.file);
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

/** The folder and the name of the nearest package around a file, or of the package with this name. */
export function packageAround(file, name) {
  for (
    let folder = dirname(file);
    folder !== dirname(folder);
    folder = dirname(folder)
  ) {
    const manifest = join(folder, "package.json");
    if (!existsSync(manifest)) continue;
    const found = JSON.parse(readFileSync(manifest, "utf8")).name;
    if (name ? found === name : found) return { folder, name: found };
  }
}

/**
 * What a package declares in the `helper-operations.json` that it exports: the Clockify operations that each
 * exported helper calls on the client it is given, and the operations whose time window only a helper
 * sends correctly. Undefined when the package exports none.
 */
export function helperManifest(name, directory) {
  const found = locate(`${name}/helper-operations.json`, directory);
  return found && JSON.parse(readFileSync(found.file, "utf8"));
}

/** The helpers that call an operation for their caller, by name, from each manifest in turn. */
export function helpersFor(operation, manifests) {
  const found = new Map();
  // A helper that calls more operations is named where no smaller one does the job: stopTimer reads the entry list,
  // and is not the way to read entries.
  const listed = manifests.flatMap((manifest) =>
    Object.entries(manifest?.helpers ?? {}).filter(([, helper]) =>
      helper.uses.includes(operation),
    ),
  );
  const single = listed.some(([, helper]) => helper.uses.length === 1);
  for (const manifest of manifests)
    for (const name of [
      ...Object.entries(manifest?.helpers ?? {})
        .filter(
          ([, helper]) =>
            helper.uses.includes(operation) &&
            (!single || helper.uses.length === 1),
        )
        .map(([name]) => name),
      ...(manifest?.wallClockWindows?.[operation]?.helpers ?? []),
    ])
      if (!found.has(name)) found.set(name, manifest.package);
  return [...found].map(([name, from]) => ({ name, package: from }));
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

/** The projections as the SDK declares them, by their name in the spec. */
function projectionsOf(spec, directory) {
  if (!spec.projections) return [];
  const { defineProjection } = peer(sdk + "/define", directory);
  const tables = createdTables(spec);
  return Object.entries(spec.projections).map(
    ([name, { changed: _changed, reconciled: _reconciled, ...options }]) => {
      const taken = [...tables].find(([table]) => table.toLowerCase() === name);
      if (taken)
        refuse(
          "E_SPEC_SCHEMA",
          `projections.${name}`,
          `Migration ${taken[1]} creates a table with this name. Give the projection another name. A later migration can copy the old rows into its table.`,
        );
      return defineProjection({ name, ...options });
    },
  );
}

/** The operations listed in each uses array of a spec. */
function usesIn(value) {
  if (Array.isArray(value)) return value.flatMap(usesIn);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) =>
    key === "uses" && Array.isArray(item) ? item : usesIn(item),
  );
}

/** Each Clockify operation that the add-on calls: those in the uses lists, and those that keep its projections. */
export const operationsOf = (spec, directory) =>
  new Set([
    ...usesIn(spec),
    ...projectionsOf(spec, directory).flatMap(({ uses }) => uses),
  ]);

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
  const copies = projectionsOf(spec, directory);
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
    const hook = type === "Lifecycle";
    // The proposal shows the reasons in calledBy and forOthers. The runtime does not know them.
    const { start, calledBy, forOthers, ...options } = input;
    if (
      start !== undefined &&
      !Object.hasOwn(spec.jobs ?? {}, start) &&
      !copies.some(({ job }) => job === start)
    )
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
        : hook && start !== undefined
          ? { start }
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
      calledBy,
      forOthers,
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
    // The reasons in without are for the proposal. The runtime does not know them.
    webhooks: map(spec.webhooks, (id, { without: _without, ...item }) => {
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
    links: map(spec.links, (id, { submit, ...item }) =>
      slot("Link", "links." + id, {
        ...item,
        ...(!item.feed && { scriptPath: actionsScript, stylePath: pageStyle }),
        ...(submit && {
          submit: slot("LinkSubmit", `links.${id}.submit`, { uses: item.uses }),
        }),
      }),
    ),
  };
  const projections = copies.map((projection) => {
    const { changed, reconciled } = spec.projections[projection.name];
    const id = "projections." + projection.name;
    return projection.with({
      ...(changed && {
        changed: slot("ProjectionChanged", id + ".changed", changed),
      }),
      ...(reconciled && {
        reconciled: slot(
          "ProjectionReconciled",
          id + ".reconciled",
          reconciled,
        ),
      }),
    });
  });
  for (const item of slots)
    if (item.start !== undefined) {
      // The kit's job of a projection has the standard states.
      const job = bindings.jobs?.[item.start] ?? {};
      item.start = {
        job: item.start,
        succeeded: startKind(
          item.id,
          job,
          job.states ?? peer(sdk + "/jobs", directory).STANDARD_JOB_STATES,
        ).succeeded,
      };
    }
  return { bindings, slots, projections };
}

/** Whether the code of a project writes out a path, as the action of a form does. */
function pathReader(directory) {
  let code;
  function read() {
    const folder = join(directory, "src");
    if (!existsSync(folder)) return "";
    return readdirSync(folder, { recursive: true })
      .filter((name) => name.endsWith(".ts") && !/^generated[\\/]/.test(name))
      .map((name) => readFileSync(join(folder, name), "utf8"))
      .join("\n");
  }
  return (path) =>
    ['"', "'", "`"].some((quote) =>
      (code ??= read())
        .split(quote + path)
        .slice(1)
        .some((rest) => !/^[\w/-]/.test(rest)),
    );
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

/** A short working call of each kit helper that its helper-operations.json names, and what the call gives. */
export const helperExamples = {
  stopTimer: [
    "const end = Date.parse(entry.timeInterval.start) + 12 * 3_600_000; if (end <= ctx.now()) { const stopped = await stopTimer(ctx.clockify, entry, { end }); … }",
    `stopTimer comes from "${sdk}/define". The example keeps the first 12 hours of a timer that somebody forgot, and leaves a shorter one alone. With ctx.now() as the end, the whole night counts. stopTimer takes the running entry that you decided on, reads the running timer again directly before the write, and compares the ID and the start in the answer. stopped.status is "stopped", "not-running", "other-stopped" or an outcome of writeOnce. After "other-stopped" the person's new timer has ended: tell them.`,
  ],
  viewerCalendar: [
    "const { timeZone, weekStart } = await viewerCalendar(ctx.clockify, ctx.claims);",
    `viewerCalendar comes from "${sdk}/define". It gives the viewer's time zone and week start. When Clockify does not give the profile, it throws, so that nothing is counted or written for the wrong days.`,
  ],
  deliveredEntry: [
    "const entry = await deliveredEntry(ctx.clockify, ctx);",
    `deliveredEntry comes from "${sdk}/define", for a webhook of time entries. It gives the entry of the delivery as Clockify has it now, or undefined when it is gone.`,
  ],
  timeEntriesIn: [
    'for await (const entry of timeEntriesIn(ctx.clockify, dayWindow("2026-01-05", "2026-01-11", "Europe/Belgrade"), { userId, types: ["REGULAR"] })) …',
    `timeEntriesIn and dayWindow come from "${sdk}/define". The loop gets each finished entry of working time that starts in those days of that time zone. Breaks, holidays and time off are entries too: list their types, BREAK, HOLIDAY and TIME_OFF, or pass "all", as decisions["period.entryTypes"] says. It leaves out a timer that still runs, unless you pass { running: true }. Without { userId } it reads every user, which needs users.list in uses.`,
  ],
  userNames: [
    "const names = await userNames(ctx.clockify);",
    `userNames comes from "${sdk}/define". It gives a Map from user ID to a name that no other person has. People who left are in it, because their entries still count. For the people who work here now, use listAll(ctx.clockify.users.list, { status: "ACTIVE", "include-roles": false }).`,
  ],
  projectManagers: [
    "const managersOf = await projectManagers(ctx.clockify); const { people, standIn } = managersOf(projectId);",
    `projectManagers comes from "${sdk}/define". It gives who manages a project. The owner and the admins stand in for a project without a manager.`,
  ],
  teamManagers: [
    "const managersOf = await teamManagers(ctx.clockify); const { people, standIn } = await managersOf(userId);",
    `teamManagers comes from "${sdk}/define". It gives who manages a person, for as many people as you like: call it once, before a loop. It needs users.findUserTeamManagers and users.list in uses.`,
  ],
  projectNames: [
    "const names = await projectNames(ctx.clockify);",
    `projectNames comes from "${sdk}/define". It gives a Map from project ID to name, archived projects included. Two projects with one name have their client beside it.`,
  ],
  workspaceCurrency: [
    "const currency = await workspaceCurrency(ctx.clockify);",
    `workspaceCurrency comes from "${sdk}/define". It gives the default currency code, such as "USD", or "" when there is none: then show the plain number, because Intl.NumberFormat refuses an empty currency. Rates, invoice amounts, report amounts and the \`total\` of an expense are in minor units: 5000 is 50.00. The \`amount\` of an expense that you write is in major units: 50 is 50.00. An \`hourlyRate\` names its own currency, which can be another one.`,
  ],
};

/** What a stub adds to an operation that a person decides on from what a page showed. */
export const seenExample = "const seen = await entryFingerprint(entry);";
const seen = [
  `  Helper: ${seenExample}`,
  `  entryFingerprint comes from "${sdk}/define". The text changes when anybody changes a field of the entry, custom fields included. A person who deletes from a page saw the entry as it was then: put the text into a hidden field beside the entry, and compare it in \`read\` of writeOnce, directly before the delete.`,
];
const unbilled = (record) => [
  `  Clockify saves ${record} without billable as not billable, also on a billable project, and it is then missing from the client's invoice. Send the billable flag of the project, from projects.get or projects.list.`,
];
const notes = {
  "timeEntries.create": unbilled("an entry"),
  "timeEntries.createForUser": unbilled("an entry"),
  "expenses.create": unbilled("an expense"),
  "users.list": [personNote],
  "timeEntries.delete": seen,
  "timeEntries.deleteMany": seen,
  "invoiceItems.import": [
    `  Clockify reads the digits of from and to on the clock of the user whose token sends them, and ignores the zone. An installation token stands for the user who installed the add-on. For a localPeriod in that user's zone send \`\${period.from}T00:00:00Z\`, and for to the day after period.through. With period.start and period.end, the invoice takes hours of the month before or after.`,
  ],
  "reports.summary": [
    `  The groups are in groupOne, and those below in children. The ID of a group is String(group._id ?? ""), empty for the group without a client, project or task. group.id compiles too, but Clockify never sends it.`,
  ],
};

/**
 * The lines that show a handler how to run one operation. A helper that a helper-operations.json names for it
 * comes with a working call. When Clockify reads the operation's time window on the caller's clock, the helper
 * replaces the direct call, because a direct call with a window is wrong.
 */
function taught(name, direct, manifests, unnamed) {
  const helpers = helpersFor(name, manifests);
  const shown = helpers.filter((helper) =>
    Object.hasOwn(helperExamples, helper.name),
  );
  const window = manifests.some(
    (manifest) => manifest?.wallClockWindows?.[name],
  );
  const lines =
    (window || unnamed.has(name)) && shown.length ? [] : [...direct];
  for (const helper of shown) {
    const [call, gives] = helperExamples[helper.name];
    lines.push(lines.length ? `  Helper: ${call}` : call, `  ${gives}`);
  }
  if (window)
    lines.push(
      `  Do not send start and end to ctx.clockify.${name}: Clockify reads them as wall-clock time in the caller's time zone, so a UTC window is shifted by hours.`,
    );
  if (unnamed.has(name))
    lines.push(`  Do not call ctx.clockify.${name} yourself. ${unnamedNote}`);
  lines.push(...(notes[name] ?? []));
  const others = Object.groupBy(
    helpers.filter((helper) => !shown.includes(helper)),
    (helper) => helper.package,
  );
  for (const [from, named] of Object.entries(others))
    lines.push(
      `  Other helpers in ${from}: ${named.map((helper) => helper.name).join(", ")}.`,
    );
  return lines.join("\n");
}

/**
 * How a handler runs each operation in its `uses` list: the call on `ctx.clockify` with the parameter names, flat
 * in one object, without `workspaceId`, and the helper to use where a package names one. The handler stubs show
 * it, so a handler needs no search through the SDK's type files.
 */
function callSheet(names, directory) {
  let find;
  try {
    ({ findOperation: find } = peer(client + "/operations", directory));
  } catch {
    return {};
  }
  const replacing = replacingOperations(directory);
  const manifests = [sdk, client].map((from) =>
    helperManifest(from, directory),
  );
  const unnamed = unnamedOperations(directory);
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
    // An update resets what its body leaves out, and Clockify refuses one without a field that it needs (a tag without
    // its name), so the stub shows how to build the body from the record.
    const update = replacing.get(name);
    const direct = update
      ? [
          `${name}({ ${fields
            .filter((field) => !field.startsWith("body"))
            .concat(`body: ${update.code}`)
            .join(", ")} })`,
          ...updateNote(update, call.slice(name.length + 1, -1)),
        ]
      : [call];
    direct[0] = "ctx.clockify." + direct[0];
    direct.splice(1, 0, ...expenseNote(name));
    calls[name] = taught(name, direct, manifests, unnamed);
  }
  return calls;
}

const required = (fields) =>
  Object.values(fields ?? {}).some((type) => !type.endsWith("?"));

/** Whether a call of a route needs more than a form sends: a path parameter or a query parameter. */
function needsAddress({ path }, { query }) {
  return path.includes("/:") || required(query);
}

/** An ID for a form on the page. A dash comes before a field ID, so without one no two element IDs are the same. */
function formId(label, forms) {
  let id = label.replaceAll("-", "_");
  for (let copy = 2; forms.some((form) => form.id === id); copy++)
    id = `${label.replaceAll("-", "_")}_${copy}`;
  return id;
}

/** The manifest names a place such as /components/1/type, which addon.spec.json does not have. */
function checkSchemaVersion({ schemaVersion, components, webhooks }, issues) {
  const values = {
    components: Object.entries(components ?? {}).map(([id, { type }]) => [
      `components.${id}.type`,
      type,
    ]),
    webhooks: Object.entries(webhooks ?? {}).flatMap(([id, { events }]) =>
      [events].flat().map((event) => [`webhooks.${id}.events`, event]),
    ),
  };
  for (const { instancePath, keyword } of issues) {
    const [, kind, index] =
      /^\/(components|webhooks)\/(\d+)\/(?:type|event)$/.exec(instancePath) ??
      [];
    // The newest schema has every value that the spec's own check allows.
    if (kind && keyword === "enum" && schemaVersion) {
      const [item, value] = values[kind][index];
      refuse(
        "E_SPEC_SCHEMA",
        item,
        `Manifest schema ${schemaVersion} does not have ${value}. Remove schemaVersion from addon.spec.json to use the newest one, which has it.`,
      );
    }
  }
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
  checkDecisions(spec.decisions);
  checkQuestions(spec.questions);
  checkWebhookEvents(spec);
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
  checkPlatform(spec);
  if (store === "memory" && spec.projections)
    refuse(
      "E_JOBS_MEMORY",
      "projections",
      `The memory store cannot hold a projection. Set store to ${targets[
        runtime
      ]
        .filter((name) => name !== "memory")
        .join(" or ")}.`,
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
  const stopped =
    versions.size > 1 &&
    stoppedByRows(
      spec,
      peer(sdk + "/stores/sql", directory).CLOCKIFY_INSTALLATIONS_TABLE_SQL,
    );
  if (stopped) {
    const { version, index, table, column } = stopped;
    refuse(
      "E_SPEC_SCHEMA",
      `migrations.${version}.statements[${index}]`,
      `This statement fails on a table ${table} that has rows, and passes on an empty one, so the release would not start where the add-on is installed. Give the new column ${column} a DEFAULT, or a value in each copied row.`,
    );
  }
  const { bindings, slots, projections } = declarations(spec, directory);
  /** What the SDK itself does to keep each projection: its calls, its hourly job and its table. */
  const kept = projections.map(({ name, uses, job, statements }) => ({
    id: "projections." + name,
    uses,
    job,
    statements,
  }));
  const catalog =
    operations ??
    peer(client + "/addon-scopes", directory).ADDON_SCOPE_OPERATIONS;
  const scopes = policy(spec, [...slots, ...kept], catalog);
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
    outside: spec.outside,
    variables: spec.variables,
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
      ...(projections.length && { projections }),
      assets,
    }).compile({ operations: catalog });
  } catch (error) {
    checkSchemaVersion(spec, error.cause?.issues ?? []);
    refuse("E_SPEC_SCHEMA", key, error.message);
  }
  const { manifest, pages, links, subscriptions } = plan;
  const byHandler = new Map(slots.map((item) => [item.handler, item]));
  const owners = new Map();
  const admins = new Set();
  for (const { spec: page, path, method, admin, subroute } of pages) {
    const item = byHandler.get(page.handler);
    if (subroute) {
      item.route = { path, method, admin };
      if (admin && item.forOthers)
        refuse(
          "E_SPEC_SCHEMA",
          item.id + ".forOthers",
          "Only admins can call this action, so it needs no reason. Remove forOthers.",
        );
    } else {
      owners.set(item.id, path);
      item.page = path;
      if (admin) admins.add(item.id);
    }
  }
  for (const { path, spec: link } of links) {
    byHandler.get(link.handler).link = { path, method: "GET" };
    if (link.submit) byHandler.get(link.submit).link = { path, method: "POST" };
  }
  const actions = {};
  const isWritten = pathReader(directory);
  const homes = [...owners].filter(([id]) => id.startsWith("components."));
  for (const slot of slots) {
    if (slot.type !== "Action" || slot.calledBy) continue;
    const { id, route, descriptor } = slot;
    const [, owner, label] = /^(?:(.+)\.)?actions\.([^.]+)$/.exec(id);
    // A button sends no fields, so only an action of a page that needs none gets one.
    const addressed = needsAddress(route, descriptor);
    if (owner && !addressed && !required(descriptor.body)) {
      // The page has a form of its own for this action. A button beside it would send none of the form's fields.
      if (isWritten(route.path)) continue;
      (actions[owners.get(owner)] ??= []).push([
        label[0].toUpperCase() + label.slice(1).replace(/[-_]+/g, " "),
        route.path,
      ]);
      continue;
    }
    // Handler code calls every other action. The stub of a page shows how, when a form can send what it needs.
    slot.unoffered = true;
    if (addressed) continue;
    const home =
      owner ??
      (homes.find(([page]) => !route.admin || admins.has(page)) ??
        [...owners].at(0))?.[0];
    const page = slots.find((item) => item.id === home);
    if (page) {
      page.forms ??= [];
      page.forms.push({
        id: formId(label, page.forms),
        label,
        path: route.path,
        body: descriptor.body ?? {},
      });
    }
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
    directory,
    manifest,
    metadata,
    bindings,
    slots,
    kept,
    schedules: [
      ...Object.keys(spec.jobs ?? {}).filter((id) => spec.jobs[id].every),
      ...projections.map(({ job }) => job),
    ],
    deliveries,
    ...(paged && { actions }),
    ...(icon && { icon }),
  };
}
