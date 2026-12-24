import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { watchedSchemas } from "./planted/schemas.mjs";
import { removeFolder, run } from "./project-tools.mjs";
import { counted } from "./text.mjs";

const id = "records.alike";
const timeoutMs = 120_000;
const bootstrap =
  "const [file, output, wanted] = process.argv.slice(1); import(file).then(({ main }) => main((name) => import(name), output, JSON.parse(wanted)));";

/** How the messages name the records that can look alike. */
const kinds = {
  entry: {
    one: "time entry",
    an: "an entry",
    short: "entry",
    several: "time entries",
    same: "start and end",
    text: "description",
    later: "one that starts a minute later",
    facts: "times",
  },
  expense: {
    one: "expense",
    an: "an expense",
    short: "expense",
    several: "expenses",
    same: "date and total",
    text: "note",
    later: "one that has another total",
    facts: "date or total",
  },
};

const repairOf = ({ an, short, facts }) =>
  `Know ${an} by its ID, not by its ${facts} or its text. In a webhook, insert a row with the ID of the ${short} under a unique key (ON CONFLICT DO NOTHING) and start a job. In the job, send the new record with ctx.processRow, with a rowKey made of that ID.`;
const list = (texts) => new Intl.ListFormat("en-GB").format(texts);
/** Such as "two time entries of one person with the same start and end". */
const pairsOf = (names) =>
  list(
    names.map(
      (name) =>
        `two ${kinds[name].several} of one person with the same ${kinds[name].same}`,
    ),
  );

/** What went wrong in the runs of a trial. Their numbers say nothing then. */
const problemsOf = ({ event: _, kind: __, ...runs }) =>
  Object.values(runs).flatMap(({ problems }) => problems);
/** Whether a second entry led to fewer new records than one that starts a minute later. */
const lost = (trial, second) =>
  // One record for each day, or for entries that overlap, stays one with the later entry too.
  trial.later.count > trial.first.count &&
  trial[second].count < trial.later.count;

const records = ({ count }) => counted(count, "new record");

/** What the first trial shows in which the add-on took one record for another one, or did its work twice. */
function wrongIn(trials) {
  const about = ({ event, kind }) =>
    `${event ? `After ${event} about` : "With"} ${kinds[kind].an}`;
  const taken = trials.find((trial) => lost(trial, "alike"));
  if (taken) {
    const { first, alike, later } = taken;
    const kind = kinds[taken.kind];
    return {
      kind,
      text: `The add-on takes one ${kind.one} for another one. ${about(taken)}, it made ${records(first)}. With a second ${kind.short} of the same person, with the same ${kind.same} but another ID and ${kind.text}, it made ${alike.count} in all, and with ${kind.later} ${later.count}. So the work for the second ${kind.short} is missing.`,
    };
  }
  const twice = trials.find(({ first, again }) => again.count > first.count);
  if (twice)
    return {
      kind: kinds[twice.kind],
      text: `The add-on makes its records again when an event comes again. ${about(twice)}, it made ${records(twice.first)}, and ${twice.again.count} when the same event came twice. Clockify can send an event more than once.`,
    };
}

/**
 * Whether the add-on takes one time entry or expense for another one with the same facts, or makes a record again for an
 * event that comes again. `unkeyed` holds the places where a job or a webhook makes a record and no key says for which one it is, as
 * `checkAddonScopes` gives them. Without such a place there is nothing to try, and the list of checks is empty.
 * @param {{ directory: string, unkeyed: readonly { readonly item: string, readonly operation: string, readonly at: string, readonly records: readonly ("entry" | "expense")[] }[], signal?: AbortSignal }} options
 */
export async function lookAlikeCheck({ directory, unkeyed, signal }) {
  if (!unkeyed.length) return [];
  const places = `The place: ${unkeyed
    .map(({ item, operation, at }) => `${item} (${operation} at ${at})`)
    .join(", ")}.`;
  const wanted = [...new Set(unkeyed.flatMap(({ records }) => records))];
  const scratch = await mkdtemp(join(tmpdir(), "clockify-alike-"));
  try {
    const output = join(scratch, "trials.json");
    const { flags, options } = watchedSchemas(directory, scratch);
    const child = await run(
      process.execPath,
      [
        ...[...flags, "--import", "tsx", "-e", bootstrap],
        new URL("./look-alikes-run.mjs", import.meta.url).href,
        output,
        JSON.stringify({
          operations: unkeyed.map(({ operation }) => operation),
          kinds: wanted,
        }),
      ],
      directory,
      { ...options, timeout: timeoutMs, signal },
    );
    const written = await readFile(output, "utf8").catch(() => undefined);
    const { skip, trials = [] } = written ? JSON.parse(written) : {};
    if (skip) return [{ id, status: "skip", message: skip }];
    // A trial has more than the first run only when the add-on made a record there.
    const tried = trials.filter(({ later }) => later);
    const clear = tried.filter((trial) => !problemsOf(trial).length);
    const wrong = wrongIn(clear);
    if (wrong)
      return [
        {
          id,
          status: "fail",
          message: `${wrong.text} ${places} ${repairOf(wrong.kind)}`,
        },
      ];
    const equal = clear.find((trial) => lost(trial, "equal"));
    if (equal)
      return [
        {
          id,
          status: "warn",
          message: `The add-on takes one ${kinds[equal.kind].one} for another one when the two are equal in all but their ID. The work for the second one is missing. ${places} ${repairOf(kinds[equal.kind])}`,
        },
      ];
    if (clear.length && clear.length === tried.length)
      return [
        {
          id,
          status: "pass",
          message: `The add-on keeps ${pairsOf([...new Set(clear.map(({ kind }) => kind))])} apart, and an event that comes again adds no record.`,
        },
      ];
    const why = !written
      ? `the check ${child.status}`
      : (trials.flatMap(problemsOf)[0] ??
        `no ${wanted.map((name) => kinds[name].short).join(" and no ")} of this check made the add-on add a record`);
    return [
      {
        id,
        status: "warn",
        message: `Nothing shows whether the add-on keeps ${pairsOf(wanted)} apart: ${why}. ${places} Test it with two such ${wanted.length > 1 ? "records" : wanted[0] === "entry" ? "entries" : "expenses"}, and with an event that comes twice.`,
      },
    ];
  } finally {
    await removeFolder(scratch);
  }
}
