import { isDeepStrictEqual } from "node:util";
import { settingFields } from "./setting-advice.mjs";

/** Text as Markdown code, with a longer fence when the text holds backticks. */
function code(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.includes("`") ? "`` " + text + " ``" : "`" + text + "`";
}
const codes = (values) => values.map(code).join(", ");
const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isScalar = (value) => value === null || typeof value !== "object";
const missing = (from, list) => list.filter((item) => !from.includes(item));
const sentence = (parts) => parts.filter(Boolean).join(". ");

/** The parts of a spec that have their own comparison. The rest is compared path by path. */
const ownParts = ["webhooks", "jobs", "migrations", "decisions", "questions"];

/** The items of a list by their id or version, or undefined when they have none or repeat one. */
function keyed(items) {
  for (const key of ["id", "version"]) {
    const keys = items.map((item) => (isObject(item) ? item[key] : undefined));
    if (keys.includes(undefined) || new Set(keys).size !== keys.length)
      continue;
    return Object.fromEntries(items.map((item) => [String(item[key]), item]));
  }
}

/** Each path whose value differs. Lists of plain values give what was added and dropped. */
function differences(before, after, path = []) {
  if (isDeepStrictEqual(before, after)) return [];
  const at = path.join(".");
  if (isObject(before) && isObject(after))
    return [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .sort()
      .flatMap((key) => differences(before[key], after[key], [...path, key]));
  // The plan of API effects shows each operation with its handlers, so a `uses` list is not shown twice.
  if (path.at(-1) === "uses" && [before, after].some(Array.isArray)) return [];
  if (Array.isArray(before) && Array.isArray(after)) {
    if ([...before, ...after].every(isScalar)) {
      const added = missing(before, after);
      const dropped = missing(after, before);
      const parts = [
        added.length && `adds ${codes(added)}`,
        dropped.length && `drops ${codes(dropped)}`,
      ].filter(Boolean);
      return [{ at, text: parts.join(" and ") || "has another order" }];
    }
    const [old, now] = [keyed(before), keyed(after)];
    if (old && now) {
      const found = differences(old, now, path);
      return found.length ? found : [{ at, text: "has another order" }];
    }
  }
  if (before === undefined) return [{ at, text: `is new: ${code(after)}` }];
  if (after === undefined)
    return [{ at, text: `is gone. It was ${code(before)}` }];
  return [{ at, text: `was ${code(before)} and is now ${code(after)}` }];
}

const inline = (found) =>
  found.map(({ at, text }) => (at ? `${code(at)} ${text}` : text)).join("; ");

/** Compare two maps by key. `describe` tells what a new item holds. `compare` tells what changed in a kept one. */
function compareMaps(
  before = {},
  after = {},
  { label, item, describe, compare },
) {
  const name = item ?? code;
  const changes = [];
  for (const key of Object.keys(after))
    if (!Object.hasOwn(before, key))
      changes.push(
        sentence([`New ${label} ${name(key)}`, describe?.(after[key], key)]),
      );
  for (const key of Object.keys(before))
    if (!Object.hasOwn(after, key))
      changes.push(`Dropped ${label} ${name(key)}`);
  for (const key of Object.keys(after)) {
    if (!Object.hasOwn(before, key)) continue;
    const found = compare(before[key], after[key], key);
    if (found) changes.push(`Changed ${label} ${name(key)}: ${found}`);
  }
  return changes;
}

const byKey = (rows, key) =>
  Object.fromEntries(rows.map((row) => [row[key], row]));

function scopeChanges(before, after) {
  const scopes = (effects) => {
    const found = {};
    for (const { operation, scope } of effects)
      if (scope !== "none") (found[scope] ??= []).push(operation);
    return found;
  };
  return compareMaps(scopes(before), scopes(after), {
    label: "scope",
    describe: (operations) => `${codes(operations)} needs it`,
    // Other operations behind the same scope show as operations.
    compare: () => "",
  });
}

function operationChanges(before, after) {
  return compareMaps(byKey(before, "operation"), byKey(after, "operation"), {
    label: "operation",
    describe: ({ write, effect, request, callers }) =>
      `It ${write ? "writes" : "reads"} (${effect}, ${code(request)}) for ${codes(callers)}`,
    compare: (old, now) => inline(differences(old, now)),
  });
}

function webhookChanges(before, after) {
  // One event and a list of one event are the same subscription.
  const lists = (hooks = {}) =>
    Object.fromEntries(
      Object.entries(hooks).map(([id, hook]) => [
        id,
        { mode: "reconcile", ...hook, events: [hook.events].flat() },
      ]),
    );
  return compareMaps(lists(before), lists(after), {
    label: "webhook",
    describe: ({ events, mode }) => `Events ${codes(events)}, mode ${mode}`,
    compare: (old, now) => inline(differences(old, now)),
  });
}

const standardStates = [
  "idle",
  "running",
  "succeeded",
  "failed",
  "interrupted",
];
const statesOf = ({ states, moves }) =>
  states ?? (moves ? Object.keys(moves) : standardStates);
const kindsOf = ({ kinds, kind }) =>
  kinds ? Object.keys(kinds) : [kind ?? "run"];

function jobChanges(before, after) {
  return compareMaps(before, after, {
    label: "job",
    describe: ({ uses: _uses, ...job }) =>
      Object.keys(job).length ? code(job) : "It starts on demand",
    compare: (old, now) =>
      inline([
        ...differences(statesOf(old), statesOf(now), ["states"]),
        ...differences(
          { ...old, states: undefined },
          { ...now, states: undefined },
        ),
      ]),
  });
}

/** The new, dropped and edited migrations, and the changes that need a migration which the spec cannot show. */
function migrationChanges(before, after) {
  const needs = [];
  if (before.store !== after.store)
    needs.push(
      `Migration needed: the store was ${code(before.store)} and is now ${code(after.store)}. The SDK copies no data between stores.`,
    );
  for (const [id, job] of Object.entries(after.jobs ?? {})) {
    const old = before.jobs?.[id];
    if (!old) continue;
    const dropped = [
      ...missing(statesOf(job), statesOf(old)),
      ...missing(kindsOf(job), kindsOf(old)),
    ];
    if (dropped.length)
      needs.push(
        `Migration needed: job ${code(id)} drops ${codes(dropped)}. A stored run in a dropped state or kind makes each read of it throw, so a new migration must move these rows of ${code("clockify_job_subjects")} first.`,
      );
  }
  const versions = (spec) => byKey(spec.migrations ?? [], "version");
  const applied =
    "The SDK applies a version once. If the approved version is deployed, its database keeps what it made, so put the change in a new version. If nothing is deployed yet, change this version.";
  return [
    ...compareMaps(versions(before), versions(after), {
      label: "migration",
      describe: ({ statements }) =>
        `Each installed database runs it once: ${codes(statements)}`,
      compare: (old, now) => {
        const found = inline(differences(old, now));
        return isDeepStrictEqual(old.statements, now.statements)
          ? found
          : `${found}. ${applied}`;
      },
    }),
    ...needs,
  ];
}

const listLabels = {
  invariants: "invariant",
  settled: "invariant when no work is pending",
  upgrade: "invariant after an upgrade",
  removed: "invariant after removal",
  steps: "step",
  faults: "fault",
};

function invariantChanges(before, after) {
  const changes = Object.entries(listLabels).flatMap(([list, label]) => {
    const named = (outline) => {
      const found = {};
      for (const item of outline.items)
        if (item.list === list) {
          const same = (found[item.name] ??= { descriptions: [], code: [] });
          same.descriptions.push(item.description ?? "");
          same.code.push(item.code);
        }
      return found;
    };
    return compareMaps(named(before), named(after), {
      label,
      item: (name) => `"${name}"`,
      describe: ({ descriptions }) => descriptions.filter(Boolean).join("; "),
      compare: (old, now) =>
        [
          !isDeepStrictEqual(old.descriptions, now.descriptions) &&
            `its description was "${old.descriptions.join("; ")}" and is now "${now.descriptions.join("; ")}"`,
          !isDeepStrictEqual(old.code, now.code) && "its code changed",
        ]
          .filter(Boolean)
          .join("; "),
    });
  });
  for (const [list, label] of Object.entries(listLabels)) {
    const names = ({ items }, { items: others }) =>
      items
        .filter(
          (item) =>
            item.list === list &&
            others.some(
              (other) => other.list === list && other.name === item.name,
            ),
        )
        .map(({ name }) => name);
    const [old, now] = [names(before, after), names(after, before)];
    if (
      !isDeepStrictEqual(old, now) &&
      isDeepStrictEqual(old.toSorted(), now.toSorted())
    )
      changes.push(
        `Changed order of each ${label}: ${now.map((name) => `"${name}"`).join(", ")}`,
      );
  }
  if (before.rest !== after.rest)
    changes.push(
      "Changed code or comments in `workflow/invariants.ts` outside the named invariants, steps and faults. Read the file",
    );
  return changes;
}

/** The changes of a file, or one line when the file differs and the comparison does not see how. */
const seen = (file, differs, changes) =>
  changes.length || !differs
    ? changes
    : [`Changed only the order or the layout in ${code(file)}. Read the file`];

function decisionChanges(before, after, label = "decision") {
  return compareMaps(before, after, {
    label,
    describe: (decision) => code(decision),
    compare: (old, now) => inline(differences(old, now)),
  });
}

/** The settings that do not take each value which an installation can have saved under the approved spec. */
function savedValueChanges(before, after) {
  const fields = ({ settings }) =>
    Object.fromEntries(
      (settings?.kind === "managed" ? settingFields(settings) : []).map(
        ({ field }) => [field.id, field],
      ),
    );
  const [old, now] = [fields(before), fields(after)];
  return Object.entries(old)
    .filter(([id, { type, fractions, allowedValues = [] }]) => {
      const field = now[id];
      return (
        field &&
        (field.type !== type ||
          (fractions && !field.fractions) ||
          missing(field.allowedValues ?? [], allowedValues).length > 0)
      );
    })
    .map(
      ([id]) =>
        `Saved values of setting ${code(id)}: an installation whose saved value does not fit the new setting uses its default. The add-on tells ${code("onError")} once for each workspace`,
    );
}

const others = (spec) =>
  Object.fromEntries(
    Object.entries(spec).filter(([key]) => !ownParts.includes(key)),
  );

/**
 * What a reviewer must review again: one sentence for each difference between an approved add-on and the current one.
 * Each side has the hash of its request, the spec, the plan of API effects, the handler IDs, the text of the
 * invariants and their outline.
 */
export function reviewChanges(before, after) {
  const handlers = (ids) => Object.fromEntries(ids.map((id) => [id, id]));
  const found = [
    ...(before.request === after.request
      ? []
      : ["Changed request. Read it below"]),
    ...seen("addon.spec.json", !isDeepStrictEqual(before.spec, after.spec), [
      ...scopeChanges(before.effects, after.effects),
      ...operationChanges(before.effects, after.effects),
      ...webhookChanges(before.spec.webhooks, after.spec.webhooks),
      ...compareMaps(handlers(before.handlers), handlers(after.handlers), {
        label: "handler",
        item: (id) => code(`src/handlers/${id}.ts`),
        compare: () => "",
      }),
      ...jobChanges(before.spec.jobs, after.spec.jobs),
      ...migrationChanges(before.spec, after.spec),
      ...decisionChanges(before.spec.decisions, after.spec.decisions),
      ...decisionChanges(
        before.spec.questions,
        after.spec.questions,
        "question",
      ),
      ...differences(others(before.spec), others(after.spec)).map(
        ({ at, text }) => `Changed spec: ${code(at)} ${text}`,
      ),
      ...savedValueChanges(before.spec, after.spec),
    ]),
    ...seen(
      "workflow/invariants.ts",
      before.invariants !== after.invariants,
      invariantChanges(before.outline, after.outline),
    ),
  ];
  // The digests differ, so a reader must never see an empty list.
  return found.length
    ? found
    : [
        "Changed only what the tool says about the same files. Review the whole proposal",
      ];
}

/** The changes as a Markdown list. */
export const changeLines = (changes) =>
  changes.map(
    (text) => `- ${text.replace(/\s*\n\s*/g, " ").replace(/\.$/, "")}.`,
  );
