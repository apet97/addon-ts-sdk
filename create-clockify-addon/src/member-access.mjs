import { tableTexts } from "./cleanup.mjs";
import { handlerFile } from "./scopes.mjs";
import { readsBody } from "./wrong-input.mjs";

/** The check tries records of this many other people. */
const somePeople = 3;
/** The tables that handlers write. The SDK's own tables hold the data of a job and who started it. */
const handlerTable = /^(?!clockify_)|^clockify_addon_data$/;
const keyColumn = /(?:id|key)$/i;
/** From this length on, a value is an ID wherever it stands, also inside JSON. A short one can be part of a number. */
const idLength = 12;

const unique = (items) => [...new Set(items)];
const names = (row, id) =>
  id.length < idLength
    ? Object.values(row).some((value) => String(value) === id)
    : JSON.stringify(row).includes(id);
/** The person to whom a record in Clockify belongs. */
const personOf = (table, row) =>
  table === "users" ? row.id : (row.userId ?? row.owner?.userId);
/** Another word and number than the owner sent before, so that the same change shows a second time. */
const reworded = (fields) =>
  fields &&
  Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [
      name,
      value === "example" ? "changed" : value === 1 ? 2 : value,
    ]),
  );

/** The rows that only one of two states has: the new, the changed and the deleted ones, as [table, row]. */
function changed(before, after) {
  const count = new Map();
  for (const row of before) count.set(row, (count.get(row) ?? 0) + 1);
  for (const row of after) count.set(row, (count.get(row) ?? 0) - 1);
  return [...count].filter(([, left]) => left).map(([row]) => JSON.parse(row));
}

/**
 * Call each action that every member can call as a plain member, with the IDs of records that belong to other people.
 * Clockify judges what the add-on does with the member's own token. It judges nothing that the add-on does with its
 * own rights, as in a job, and nothing that a handler writes into its own tables: there the add-on must look at who
 * asks. `call(slot, sample, person)` sends a request and returns the answer with the calls that the add-on made.
 */
export async function memberAccess({
  slots,
  clock,
  db,
  directory,
  sampleOf,
  call,
  isWrite,
}) {
  const open = slots.filter(
    ({ type, route }) => type === "Action" && !route.admin,
  );
  if (!open.length)
    return { none: "The add-on has no action that every member can call." };
  const member = clock.state.users.find(
    ({ id, roles }) => id !== clock.userId && !roles.length,
  ).id;
  const records = () =>
    Object.entries(clock.state).flatMap(([table, rows]) =>
      Array.isArray(rows) ? rows.map((row) => [table, row]) : [],
    );
  const isTheirs = ([table, row]) =>
    (personOf(table, row) ?? member) !== member;
  /** Clockify's records and the add-on's rows, each as text. */
  async function state() {
    const own = db ? await tableTexts(db) : [];
    return {
      clockify: records().map((row) => JSON.stringify(row)),
      own: own
        .filter(([table]) => handlerTable.test(table))
        .flatMap(([table, rows]) =>
          JSON.parse(rows).map((row) => JSON.stringify([table, row])),
        ),
    };
  }

  /** The IDs to try in a field for a record of `table`, or in one that names no record of Clockify. */
  function theirs(table, own) {
    const { entries, approvals } = clock.state;
    const people = unique(entries.map(({ userId }) => userId))
      .filter((id) => id !== member)
      .slice(0, somePeople);
    if (table === "users") return people;
    if (table === "entries")
      return people.map(
        (person) => entries.findLast(({ userId }) => userId === person).id,
      );
    const known = new Set([
      clock.workspaceId,
      clock.addonId,
      ...records().map(([, { id }]) => id),
    ]);
    const others = records().filter(isTheirs);
    const kept = new Map();
    for (const [name, row] of own.map((text) => JSON.parse(text)))
      if (!names(row, member) && others.some(([, { id }]) => names(row, id)))
        for (const [column, value] of Object.entries(row))
          if (keyColumn.test(column) && value && !known.has(String(value)))
            kept.set(`${name}.${column}`, String(value));
    return [
      ...(table
        ? approvals
            .filter((row) => isTheirs([table, row]))
            .slice(0, somePeople)
            .map(({ id }) => id)
        : []),
      ...kept.values(),
    ];
  }

  /** What a request changed that belongs to another person, although nobody asked Clockify for the member. */
  function unasked(before, after, sent, calls) {
    const done = calls.filter(({ ok }) => ok);
    const foreign = changed(before.clockify, after.clockify).filter(
      (each) => isTheirs(each) || sent.some((id) => names(each[1], id)),
    );
    const writes = done.filter(
      ({ operation, by, request }) =>
        by !== member &&
        isWrite(operation) &&
        foreign.some(([table, row]) =>
          [row.id, personOf(table, row)].some(
            (id) => id && request.includes(id),
          ),
        ),
    );
    const others = records().filter(isTheirs);
    const rows = changed(before.own, after.own).filter(([, row]) => {
      if (!sent.some((id) => names(row, id))) return false;
      const about = [...sent, ...others.map(([, { id }]) => id)].filter((id) =>
        names(row, id),
      );
      return !done.some(
        ({ by, request }) =>
          by === member && about.some((id) => request.includes(id)),
      );
    });
    return unique([
      ...writes.map(
        ({ operation }) => `${operation} with the rights of the add-on`,
      ),
      ...rows.map(([table]) => `a row of ${table}`),
    ]);
  }

  const failures = [];
  const meant = [];
  const warnings = [];
  for (const slot of open) {
    const name = `${slot.route.method} ${slot.route.path}`;
    if (
      !slot.start &&
      !slot.descriptor.body &&
      (await readsBody(directory, handlerFile(slot)))
    ) {
      warnings.push(`${name} (the spec does not declare its body)`);
      continue;
    }
    let found = [];
    let missing = false;
    let more = true;
    for (let turn = 0; more && !found.length; turn++) {
      more = false;
      const before = await state();
      const sent = [];
      const sample = sampleOf(slot, (table) => {
        if (table && !["users", "entries", "approvals"].includes(table))
          return clock.state[table][0]?.id;
        const ids = theirs(table, before.own);
        const id = ids[turn] ?? ids.at(-1);
        more ||= turn + 1 < ids.length;
        if (id) sent.push(id);
        else missing = true;
        return id;
      });
      const { value: response, calls } = await call(
        slot,
        {
          ...sample,
          query: reworded(sample.query),
          body: reworded(sample.body),
        },
        { user: member },
      );
      if (response.ok) found = unasked(before, await state(), sent, calls);
    }
    if (found.length)
      (slot.forOthers ? meant : failures).push(`${name} (${found.join(", ")})`);
    else if (missing)
      warnings.push(`${name} (no record of another person has such an ID)`);
  }
  return {
    failures,
    failed:
      "With these actions, a plain member changes what belongs to another person, and nothing asks whether Clockify allows it. In the handler, compare the person of the record with ctx.userId, use isAdmin(ctx), or read the record with ctx.clockify, which has the rights of the person who calls. A job has the rights of the add-on, so look before you start it. Or set accessLevel of the action to ADMINS. If every member may do this, say why in forOthers of the action in addon.spec.json. Actions:",
    warnings,
    warned:
      "This check could not try these actions as a plain member with the ID of another person's record, so test that yourself:",
    passed: `A plain member changes nothing that belongs to another person.${meant.length ? ` On purpose: ${meant.join(", ")}.` : ""}`,
  };
}
