import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { refuse } from "./schema.mjs";
import { analyseAddon, handlerFile, handlerOf } from "./scopes.mjs";
import { catalogFor, operationFacts } from "./workflow.mjs";

const specFile = "addon.spec.json";

/** The projects of a directory: the directory itself when it has a spec, else each folder in it that has one. */
async function projectsIn(directory) {
  if (existsSync(join(directory, specFile))) return [directory];
  const names = await readdir(directory).catch((error) => {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return [];
    throw error;
  });
  const found = names
    .filter((name) => !name.startsWith("."))
    .sort()
    .map((name) => join(directory, name))
    .filter((folder) => existsSync(join(folder, specFile)));
  if (!found.length)
    refuse(
      "E_IMPACT",
      directory,
      `Neither this folder nor a folder in it has an ${specFile}.`,
    );
  return found;
}

/** The drifted and the unjudged operations of a drift report that clockify-ts-sdk's drift check wrote. */
async function readDriftReport(file) {
  const invalid = (reason) =>
    refuse(
      "E_IMPACT",
      file,
      `${reason} Give the drift-report.json that the drift check of clockify-ts-sdk writes (npm run drift:live -- --out <dir>).`,
    );
  const text = await readFile(file, "utf8").catch((error) =>
    invalid(`Cannot read the drift report (${error.code}).`),
  );
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    invalid("This is not JSON.");
  }
  if (
    report?.kind !== "clockify-drift-report" ||
    report.schemaVersion !== 1 ||
    !Array.isArray(report.steps)
  )
    invalid("This is not a drift report of schema version 1.");
  const drifted = new Map();
  const unjudged = new Set();
  for (const { action, checks } of report.steps)
    for (const { result, check, field, expected, observed } of checks) {
      if (result === "inconclusive") unjudged.add(action);
      if (result !== "drift") continue;
      const found = drifted.get(action) ?? new Map();
      const line = `${check}${field ? ` of ${field}` : ""}: expected ${[expected].flat().join(" or ")}, observed ${observed}`;
      drifted.set(action, found.set(line, line));
    }
  return {
    file,
    verdict: report.verdict,
    drifted: new Map(
      [...drifted].map(([action, lines]) => [action, [...lines.keys()]]),
    ),
    unjudged: [...unjudged].sort(),
  };
}

/** What makes Clockify, a user or the schedule run a handler, in the words of the spec. */
function triggerOf(slot, plan) {
  const { id, type, descriptor } = slot;
  const owner = id.split(".").slice(0, -2).join(".");
  if (type === "Webhook")
    return `webhook on ${[descriptor.events].flat().join(", ")}`;
  if (type === "Job") {
    if (descriptor.every) return `job, every ${descriptor.every}`;
    const starters = plan.slots.filter(
      ({ start }) => start && `jobs.${start.job}` === id,
    );
    return `job, started ${starters.length ? `by ${starters.map((item) => item.id).join(", ")}` : "on demand"}`;
  }
  const projection = id.slice(0, id.lastIndexOf("."));
  if (type === "ProjectionChanged") return `webhook of ${projection}`;
  if (type === "ProjectionReconciled") return `hourly job of ${projection}`;
  if (type === "Lifecycle") return "lifecycle event";
  if (type === "Link") return "link page";
  if (type === "LinkSubmit") return "form of a link page";
  if (type === "Component")
    return descriptor.type ? `page, ${descriptor.type}` : "settings page";
  return `${type.toLowerCase()} of ${owner ? `the page ${owner}` : "the add-on's pages"}`;
}

/** Where one project's code uses the operations. */
async function addonImpact(directory, wanted) {
  const { spec, plan, analysis } = await analyseAddon(directory);
  const uses = [];
  const unresolved = [];
  const called = new Set();
  const slots = plan.slots.filter(({ start }) => !start);
  for (const slot of slots) {
    const file = handlerFile(slot);
    const found = analysis.reach(file);
    const place = {
      handler: slot.id,
      file,
      trigger: triggerOf(slot, plan),
    };
    const seen = new Set();
    for (const { operation, at, via, may } of found?.calls ?? []) {
      const key = [operation, at, via].join(" ");
      if (!wanted.has(operation) || seen.has(key)) continue;
      // The add-on's client refuses an operation outside `uses`, so a helper cannot make this optional call.
      if (may && !slot.uses.includes(operation)) continue;
      seen.add(key);
      called.add(`${handlerOf(slot)} ${operation}`);
      uses.push({ ...place, operation, at, ...(via && { via }), may });
    }
    for (const at of new Set(found?.dynamic)) unresolved.push({ ...place, at });
  }
  // The SDK makes these calls to keep a projection, so no line of the project shows them.
  for (const projection of plan.kept)
    for (const operation of projection.uses)
      if (wanted.has(operation))
        uses.push({
          handler: projection.id,
          file: "addon.spec.json",
          trigger: "webhooks and hourly job of the SDK",
          operation,
          at: "addon.spec.json",
          via: "defineProjection",
          may: false,
        });
  const declared = slots.flatMap((slot) =>
    slot.type === "LinkSubmit"
      ? []
      : slot.uses
          .filter(
            (operation) =>
              wanted.has(operation) &&
              !called.has(`${handlerOf(slot)} ${operation}`),
          )
          .map((operation) => ({ handler: slot.id, operation })),
  );
  return { key: spec.key, name: spec.name, uses, declared, unresolved };
}

/** The facts of each named operation, from the first project whose client knows it. */
function knownOperations(projects, names) {
  const facts = new Map();
  for (const project of projects) {
    const missing = names.filter((name) => !facts.has(name));
    if (!missing.length) break;
    const catalog = catalogFor(project);
    for (const name of missing)
      if (catalog.operations.some(({ operation }) => operation === name))
        facts.set(name, operationFacts(name, catalog));
  }
  return new Map(
    names
      .filter((name) => facts.has(name))
      .map((name) => [name, facts.get(name)]),
  );
}

/**
 * Find each handler and file line that uses a Clockify operation, in one project or in each project of a folder.
 * A call through a helper of the SDK or the kit counts, as the helper's package lists it. `report` takes the
 * operations from the drifted checks of a drift report.
 */
export async function findAddonImpact({
  directory = ".",
  operations = [],
  report: reportFile,
} = {}) {
  const root = resolve(directory);
  const projects = await projectsIn(root);
  const report =
    reportFile === undefined
      ? undefined
      : await readDriftReport(resolve(reportFile));
  const names = [
    ...new Set(report ? report.drifted.keys() : operations),
  ].sort();
  if (!report && !names.length)
    refuse("E_IMPACT", "--impact", "Name at least one operation.");
  const facts = knownOperations(projects, names);
  const unknown = names.filter((name) => !facts.has(name));
  // A name typed by hand is a mistake. A drift report can come from a newer client than the one of the add-ons.
  if (!report && unknown.length)
    refuse(
      "E_OPERATION_UNKNOWN",
      unknown.join(", "),
      "The Clockify catalog of the installed client has no such operation. Use a name such as projects.create.",
    );
  const wanted = new Set(facts.keys());
  const addons = [];
  // One TypeScript program at a time: each holds the whole project in memory.
  for (const project of wanted.size ? projects : []) {
    const at = { directory: project };
    try {
      addons.push({ ...at, ...(await addonImpact(project, wanted)) });
    } catch (error) {
      // One project that cannot be read must not hide the answer for the others.
      addons.push({ ...at, error: error.message });
    }
  }
  return {
    directory: root,
    ok: addons.every(({ error }) => error === undefined),
    ...(report && {
      report: {
        file: report.file,
        verdict: report.verdict,
        unjudged: report.unjudged,
        unknown,
      },
    }),
    operations: [...facts.values()].map(
      ({ operation, request, effect, write, scope }) => {
        const drift = report?.drifted.get(operation);
        return {
          operation,
          request,
          effect,
          write,
          scope,
          ...(drift && { drift }),
        };
      },
    ),
    addons,
  };
}

/** The lines that `--impact` prints for a person. */
export function impactLines({ report, operations, addons }) {
  const facts = new Map(operations.map((row) => [row.operation, row]));
  const kind = (operation) => (facts.get(operation).write ? "write" : "read");
  const lines = [];
  if (report) {
    lines.push(
      `Drift report ${relative(process.cwd(), report.file)}: ${report.verdict}. Drifted: ${[...operations.map(({ operation }) => operation), ...report.unknown].sort().join(", ") || "nothing"}.`,
    );
    if (report.unknown.length)
      lines.push(
        `Not checked, because the installed client does not know them: ${report.unknown.join(", ")}.`,
      );
    if (report.unjudged.length)
      lines.push(`Not judged by the report: ${report.unjudged.join(", ")}.`);
  }
  for (const { operation, request, effect, scope, drift } of operations) {
    lines.push(
      `${operation}: ${request}, ${effect === kind(operation) ? effect : `${kind(operation)} (${effect})`}, scope ${scope}.`,
      ...(drift ?? []).map((line) => `  drift  ${line}`),
    );
  }
  if (!operations.length) return lines;
  const affected = addons.filter(
    ({ error, uses, declared, unresolved }) =>
      error !== undefined ||
      uses.length ||
      declared.length ||
      unresolved.length,
  );
  for (const addon of affected) {
    const folder = relative(process.cwd(), addon.directory) || ".";
    if (addon.error !== undefined) {
      lines.push("", `${folder}: not checked. ${addon.error}`);
      continue;
    }
    lines.push("", `${addon.key} (${folder})`);
    let handler;
    for (const use of addon.uses) {
      if (use.handler !== handler)
        lines.push(`  ${use.handler} (${use.trigger})`);
      handler = use.handler;
      lines.push(
        `    ${kind(use.operation)}  ${use.operation} at ${join(folder, use.at)}${use.via ? `, through ${use.via}` : ""}${use.may ? ", for some inputs only" : ""}`,
      );
    }
    for (const { handler: id, operation } of addon.declared)
      lines.push(
        `  ${id} lists ${operation} in uses, but no call was found. Read the handler.`,
      );
    for (const { handler: id, at } of addon.unresolved)
      lines.push(
        `  ${id} picks an operation by a computed name at ${join(folder, at)}. Read that line.`,
      );
  }
  const using = addons.filter(({ uses }) => uses?.length).length;
  const unsure = affected.length - using;
  const them = operations.length === 1 ? "it" : "them";
  lines.push(
    "",
    `${using} of ${addons.length} add-ons ${using === 1 ? "uses" : "use"} ${them}.${unsure ? ` ${unsure} more can use ${them}: read the lines above.` : ""}`,
  );
  return lines;
}
