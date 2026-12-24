import { settingFields } from "./setting-advice.mjs";
import { load } from "./project-tools.mjs";

/** The parts of the proposal that say what the spec makes: the add-on, its settings, its tables and its plan. */

const code = (value) => "`" + value + "`";
const list = (items) =>
  new Intl.ListFormat("en-GB", { type: "conjunction" }).format(items);

/** The tables that uninstall cannot empty, since it deletes by the workspace_id column, and migrations that may not have run. */
export function tableRisks(spec, tables) {
  const unproved =
    spec.store === "postgres" && spec.migrations?.length
      ? [
          `The migrations are for PostgreSQL. ${code("--workflow propose")} runs them only when ${code("CLOCKIFY_TEST_POSTGRES_URL")} names a test database, so ask the author whether it did. A migration that fails later needs a new approval.`,
        ]
      : [];
  const kept = [...tables]
    .filter(([, scoped]) => !scoped)
    .map(
      ([name]) =>
        `The table ${code(name)} has no ${code("workspace_id")} column, so uninstall does not delete its rows by workspace. The audit fails when such a row holds the workspace's ID.`,
    );
  return [...kept, ...unproved];
}

/** Who can open a page or call a route. */
function access({ type, route, link, descriptor }) {
  if (link) return "anyone with the link";
  if (type === "Component") return descriptor.accessLevel ?? "EVERYONE";
  return route.admin ? "ADMINS" : "EVERYONE";
}

/** The part of the spec that has a job. The SDK names the hourly job of a projection `projection.<name>`. */
const partOf = (job) =>
  job.startsWith("projection.")
    ? job.replace("projection.", "projections.")
    : "jobs." + job;

/** Each way in which a handler starts, with the people who can start it. */
function startsOf(slot, spec, slots) {
  const own = code(slot.id);
  if (slot.type === "Webhook") return [`${own} (a Clockify event)`];
  if (slot.type === "ProjectionChanged")
    return [`${own} (a Clockify event of a time entry)`];
  if (slot.type === "Lifecycle") return [`${own} (a lifecycle event)`];
  const reconciled = slot.type === "ProjectionReconciled";
  if (slot.type !== "Job" && !reconciled) return [`${own} (${access(slot)})`];
  // `reconciled` runs at the end of the projection's hourly job, whoever started it.
  const part = reconciled ? slot.id.replace(/\.reconciled$/, "") : slot.id;
  const starters = slots.filter(
    ({ start }) => start && partOf(start.job) === part,
  );
  const by = [
    ...(reconciled || spec.jobs[part.slice("jobs.".length)].every
      ? ["a schedule"]
      : []),
    ...starters.map((starter) =>
      starter.type === "Lifecycle"
        ? "each installation"
        : `${code(starter.id)}, ${access(starter)}`,
    ),
  ];
  return [`${own} (${by.join("; ") || "started by a handler"})`];
}

/**
 * Each operation that deletes or overwrites a record that is already in Clockify, with who can start it. The effect
 * comes from the behaviour model, or from the method when the model does not know the operation.
 */
export function overwriteRisks(spec, { slots }, effects) {
  const byId = new Map(slots.map((slot) => [slot.id, slot]));
  return effects.flatMap(({ operation, effect, request, callers }) => {
    const deletes = effect === "delete" || request.startsWith("DELETE ");
    if (!deletes && effect !== "update" && !/^(?:PUT|PATCH) /.test(request))
      return [];
    const starts = callers.flatMap((id) => startsOf(byId.get(id), spec, slots));
    return [
      `${code(operation)} ${deletes ? "deletes" : "overwrites"} a record in Clockify, which can belong to another person. It runs in ${list(starts)}. Check that this is right for every record that the add-on can reach.`,
    ];
  });
}

/** Each request that needs a higher plan than the lowest plan of the add-on, per operation. */
export function planRisks(directory, plan, effects) {
  const lowest = plan.manifest.minimalSubscriptionPlan;
  const sdk = load("@apet97/clockify115-sdk/capabilities", directory);
  const kit = load("@apet97/clockify-addon-sdk/testing", directory);
  if (!sdk || !kit) return [];
  const byOperation = Map.groupBy(
    kit.planLimits(
      sdk.canPerform,
      effects.map(({ operation }) => operation),
      lowest,
    ),
    ({ operation }) => operation,
  );
  return [...byOperation].map(
    ([operation, limits]) =>
      `${code(operation)} works on ${lowest}, the lowest plan, but not with every field. ${limits
        .map(
          ({ requiredPlan, needs }) =>
            `${requiredPlan} is needed for ${list(needs)}.`,
        )
        .join(
          " ",
        )} If the add-on sends one of these, set ${code("minimalSubscriptionPlan")} to that plan.`,
  );
}

export function settingLines(settings, bound) {
  if (!settings) return ["- None."];
  if (settings.kind !== "managed")
    return ["- A settings page that the add-on serves (hosted)."];
  const numbers = ({ type, fractions }) =>
    type === "NUMBER"
      ? `, ${fractions ? "fractions allowed" : "whole numbers only"}`
      : "";
  return settingFields(bound).map(
    ({ field }) =>
      `- ${code(field.id)} "${field.name}" (${field.type}${numbers(field)}, default ${JSON.stringify(field.value ?? null)}, ${field.accessLevel} can change it)${field.description ? `: ${field.description}` : ""}`,
  );
}

/** One line for each part of the add-on: pages, routes, webhooks, jobs, projections, lifecycle hooks and tables. */
export function addonLines(spec, { manifest, slots }, stored) {
  const slotsOf = (prefix) => slots.filter(({ id }) => id.startsWith(prefix));
  // A page's own actions and views (components.<id>.views.<view>) are routes, not pages.
  const nested = (slot) => slot.id.split(".").length > 2;
  const calls = (uses) =>
    uses?.length ? `, calls ${uses.map(code).join(", ")}` : "";
  const address = ({ route, link }) => {
    const { method, path } = route ?? link;
    return `${method} ${code(path)}`;
  };
  const tables = [...stored];
  const swept = tables.filter(([, scoped]) => scoped).map(([name]) => name);
  return [
    `- Runtime ${code(spec.runtime)}, store ${code(spec.store)}, manifest schema ${manifest.schemaVersion}, lowest plan ${manifest.minimalSubscriptionPlan}.`,
    `- Description: ${spec.description || "(none)"}`,
    `- Manifest scopes: ${manifest.scopes.length ? manifest.scopes.map(code).join(", ") : "none"}.`,
    ...slotsOf("components.")
      .filter((slot) => !nested(slot))
      .map(
        (slot) =>
          `- Page ${code(slot.id)}: ${slot.descriptor.type} "${slot.descriptor.label ?? spec.name}", ${access(slot)}${calls(slot.uses)}.`,
      ),
    ...[
      ...slotsOf("components.").filter(nested),
      ...slotsOf("settings."),
      ...slotsOf("actions."),
      ...slotsOf("views."),
      ...slotsOf("links."),
    ].map(
      (slot) =>
        `- Route ${code(slot.id)}, ${address(slot)}, ${access(slot)}${slot.start ? `, starts ${code(partOf(slot.start.job))}` : ""}${calls(slot.uses)}.`,
    ),
    ...slots
      .filter((slot) => slot.calledBy)
      .map(
        (slot) =>
          `- No page calls ${code(slot.id)}. Its caller: ${slot.calledBy}`,
      ),
    ...slots
      .filter((slot) => slot.forOthers)
      .map(
        (slot) =>
          `- With ${code(slot.id)} every member can change what belongs to another person, and Clockify does not check it: ${slot.forOthers}`,
      ),
    ...Object.entries(spec.webhooks ?? {}).map(
      ([id, hook]) =>
        `- Webhook ${code("webhooks." + id)} on ${[hook.events].flat().join(", ")}, mode ${hook.mode ?? "reconcile"}${calls(hook.uses)}.`,
    ),
    ...Object.entries(spec.webhooks ?? {}).flatMap(([id, hook]) =>
      Object.entries(hook.without ?? {}).map(
        ([event, reason]) =>
          `- Webhook ${code("webhooks." + id)} leaves out ${event} on purpose: ${reason}`,
      ),
    ),
    ...Object.entries(spec.jobs ?? {}).map(
      ([id, job]) =>
        `- Job ${code("jobs." + id)}${job.every ? `, every ${job.every}` : ", started on demand"}${job.concurrency ? `, ${job.concurrency}` : ""}${calls(job.uses)}.`,
    ),
    ...Object.entries(spec.projections ?? {}).map(
      ([name, { fields = [], running, since }]) =>
        `- Projection ${code("projections." + name)}: a copy of ${since ? `the time entries of the last ${since.days} days` : "every time entry"}, ${running ? "with running timers" : "finished entries only"}${fields.length ? `, with ${fields.map(code).join(", ")}` : ""}. The SDK keeps it with webhooks and an hourly job.`,
    ),
    ...slotsOf("projections.").map(
      (slot) => `- Handler ${code(slot.id)}${calls(slot.uses)}.`,
    ),
    ...slotsOf("lifecycle.").map(
      (slot) =>
        `- Lifecycle ${code(slot.id)}${slot.start ? `, starts ${code(partOf(slot.start.job))}` : ""}${calls(slot.uses)}.`,
    ),
    tables.length
      ? `- Stored tables: ${tables.map(([name]) => code(name)).join(", ")}. Uninstall deletes the workspace's rows from ${swept.length === tables.length ? "each" : swept.map(code).join(", ") || "none of them"}.`
      : "- Stored tables of its own: none. Handlers can still keep data in `ctx.storage` and `ctx.secrets`, which this proposal does not list. Uninstall deletes it.",
  ];
}
