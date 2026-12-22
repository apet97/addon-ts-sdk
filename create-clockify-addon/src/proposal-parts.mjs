import { settingFields } from "./invariants-check.mjs";
import { planLimits } from "./spec-rules.mjs";

/** The parts of the proposal that say what the spec makes: the add-on, its settings, its tables and its plan. */

const code = (value) => "`" + value + "`";
const list = (items) =>
  new Intl.ListFormat("en-GB", { type: "conjunction" }).format(items);

/** Each table that the migrations create, and whether a statement gives it a workspace_id column. */
function tablesOf(spec) {
  const tables = new Map();
  for (const { statements } of spec.migrations ?? [])
    for (const statement of statements) {
      const text =
        typeof statement === "string"
          ? statement
          : (statement.sql ?? Object.values(statement).join(" "));
      const names = [
        ...text.matchAll(
          /\b(?:CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?|ALTER\s+TABLE\s+)["`]?([A-Za-z_]\w*)/gi,
        ),
      ];
      for (const [match, name] of names)
        if (/^CREATE/i.test(match) || tables.has(name))
          tables.set(name, tables.get(name) || /\bworkspace_id\b/i.test(text));
    }
  return tables;
}

/** The tables that uninstall cannot empty, since it deletes by the workspace_id column, and migrations that may not have run. */
export function tableRisks(spec) {
  const unproved =
    spec.store === "postgres" && spec.migrations?.length
      ? [
          `The migrations are for PostgreSQL. ${code("--workflow propose")} runs them only when ${code("CLOCKIFY_TEST_POSTGRES_URL")} names a test database, so ask the author whether it did. A migration that fails later needs a new approval.`,
        ]
      : [];
  const kept = [...tablesOf(spec)]
    .filter(([, scoped]) => !scoped)
    .map(
      ([name]) =>
        `The table ${code(name)} has no ${code("workspace_id")} column, so uninstall does not delete its rows by workspace. The audit fails when such a row holds the workspace's ID.`,
    );
  return [...kept, ...unproved];
}

/** Each request that needs a higher plan than the lowest plan of the add-on, per operation. */
export function planRisks(directory, plan, effects) {
  const lowest = plan.manifest.minimalSubscriptionPlan;
  return planLimits(
    directory,
    plan.manifest,
    effects.map(({ operation }) => operation),
  ).map(
    ({ operation, needs }) =>
      `${code(operation)} works on ${lowest}, the lowest plan, but not with every field. ${Object.entries(
        needs,
      )
        .map(([higher, labels]) => `${higher} is needed for ${list(labels)}.`)
        .join(
          " ",
        )} If the add-on sends one of these, set ${code("minimalSubscriptionPlan")} to that plan.`,
  );
}

export function settingLines(settings, bound) {
  if (!settings) return ["- None."];
  if (settings.kind !== "managed")
    return ["- A settings page that the add-on serves (hosted)."];
  return settingFields(bound).map(
    ({ field }) =>
      `- ${code(field.id)} "${field.name}" (${field.type}, default ${JSON.stringify(field.value ?? null)}, ${field.accessLevel} can change it)${field.description ? `: ${field.description}` : ""}`,
  );
}

/** One line for each part of the add-on: pages, routes, webhooks, jobs, lifecycle hooks and tables. */
export function addonLines(spec, { manifest, slots }) {
  const slotsOf = (prefix) => slots.filter(({ id }) => id.startsWith(prefix));
  // A page's own actions and views (components.<id>.views.<view>) are routes, not pages.
  const nested = (slot) => slot.id.split(".").length > 2;
  const calls = (uses) =>
    uses?.length ? `, calls ${uses.map(code).join(", ")}` : "";
  const access = (slot) =>
    slot.route?.path
      ? `, ${slot.route.method} ${code(slot.route.path)}, ${slot.route.admin ? "ADMINS" : "EVERYONE"}`
      : "";
  const tables = [...tablesOf(spec)];
  const swept = tables.filter(([, scoped]) => scoped).map(([name]) => name);
  return [
    `- Runtime ${code(spec.runtime)}, store ${code(spec.store)}, manifest schema ${manifest.schemaVersion}, lowest plan ${manifest.minimalSubscriptionPlan}.`,
    `- Description: ${spec.description || "(none)"}`,
    `- Manifest scopes: ${manifest.scopes.length ? manifest.scopes.map(code).join(", ") : "none"}.`,
    ...slotsOf("components.")
      .filter((slot) => !nested(slot))
      .map(
        (slot) =>
          `- Page ${code(slot.id)}: ${slot.descriptor.type} "${slot.descriptor.label ?? spec.name}", ${slot.descriptor.accessLevel ?? "EVERYONE"}${calls(slot.uses)}.`,
      ),
    ...[
      ...slotsOf("components.").filter(nested),
      ...slotsOf("settings."),
      ...slotsOf("actions."),
      ...slotsOf("views."),
      ...slotsOf("links."),
    ].map(
      (slot) =>
        `- Route ${code(slot.id)}${access(slot)}${slot.start ? `, starts ${code("jobs." + slot.start.job)}` : ""}${calls(slot.uses)}.`,
    ),
    ...Object.entries(spec.webhooks ?? {}).map(
      ([id, hook]) =>
        `- Webhook ${code("webhooks." + id)} on ${[hook.events].flat().join(", ")}, mode ${hook.mode ?? "reconcile"}${calls(hook.uses)}.`,
    ),
    ...Object.entries(spec.jobs ?? {}).map(
      ([id, job]) =>
        `- Job ${code("jobs." + id)}${job.every ? `, every ${job.every}` : ", started on demand"}${job.concurrency ? `, ${job.concurrency}` : ""}${calls(job.uses)}.`,
    ),
    ...slotsOf("lifecycle.").map(
      (slot) => `- Lifecycle ${code(slot.id)}${calls(slot.uses)}.`,
    ),
    tables.length
      ? `- Stored tables: ${tables.map(([name]) => code(name)).join(", ")}. Uninstall deletes the workspace's rows from ${swept.length === tables.length ? "each" : swept.map(code).join(", ") || "none of them"}.`
      : "- Stored tables: none.",
  ];
}
