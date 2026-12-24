import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeFolder, run } from "./project-tools.mjs";
import { counted } from "./text.mjs";

const id = "records.alike";
const timeoutMs = 120_000;
const bootstrap =
  "const [file, output, operations] = process.argv.slice(1); import(file).then(({ main }) => main((name) => import(name), output, JSON.parse(operations)));";

const repair =
  "Know an entry by its ID, not by its times or its text. In a webhook, insert a row with the ID of the entry under a unique key (ON CONFLICT DO NOTHING) and start a job. In the job, send the new record with ctx.processRow, with a rowKey made of that ID.";

/** What went wrong in the runs of a trial. Their numbers say nothing then. */
const problemsOf = ({ event: _, ...runs }) =>
  Object.values(runs).flatMap(({ problems }) => problems);
/** Whether a second entry led to fewer new records than one that starts a minute later. */
const lost = (trial, second) =>
  // One record for each day, or for entries that overlap, stays one with the later entry too.
  trial.later.count > trial.first.count &&
  trial[second].count < trial.later.count;

const records = ({ count }) => counted(count, "new record");

/** The sentences about the first trial in which the add-on took one entry for another one, or did its work twice. */
function wrongIn(trials) {
  const about = ({ event }) => (event ? `After ${event} about` : "With");
  const taken = trials.find((trial) => lost(trial, "alike"));
  if (taken) {
    const { first, alike, later } = taken;
    return `The add-on takes one time entry for another one. ${about(taken)} an entry, it made ${records(first)}. With a second entry of the same person, with the same start and end but another ID and description, it made ${alike.count} in all, and with one that starts a minute later ${later.count}. So the work for the second entry is missing.`;
  }
  const twice = trials.find(({ first, again }) => again.count > first.count);
  if (twice)
    return `The add-on makes its records again when an event comes again. ${about(twice)} an entry, it made ${records(twice.first)}, and ${twice.again.count} when the same event came twice. Clockify can send an event more than once.`;
}

/**
 * Whether the add-on takes one time entry for another one with the same times, or makes a record again for an event that
 * comes again. `unkeyed` holds the places where a job or a webhook makes a record and no key says for which one it is, as
 * `checkAddonScopes` gives them. Without such a place there is nothing to try, and the list of checks is empty.
 * @param {{ directory: string, unkeyed: readonly { readonly item: string, readonly operation: string, readonly at: string }[], signal?: AbortSignal }} options
 */
export async function lookAlikeCheck({ directory, unkeyed, signal }) {
  if (!unkeyed.length) return [];
  const places = `The place: ${unkeyed
    .map(({ item, operation, at }) => `${item} (${operation} at ${at})`)
    .join(", ")}.`;
  const scratch = await mkdtemp(join(tmpdir(), "clockify-alike-"));
  try {
    const output = join(scratch, "trials.json");
    const child = await run(
      process.execPath,
      [
        ...["--import", "tsx", "-e", bootstrap],
        new URL("./look-alikes-run.mjs", import.meta.url).href,
        output,
        JSON.stringify(unkeyed.map(({ operation }) => operation)),
      ],
      directory,
      { timeout: timeoutMs, signal },
    );
    const written = await readFile(output, "utf8").catch(() => undefined);
    const { skip, trials = [] } = written ? JSON.parse(written) : {};
    if (skip) return [{ id, status: "skip", message: skip }];
    // A trial has more than the first run only when the add-on made a record there.
    const tried = trials.filter(({ later }) => later);
    const clear = tried.filter((trial) => !problemsOf(trial).length);
    const wrong = wrongIn(clear);
    if (wrong)
      return [{ id, status: "fail", message: `${wrong} ${places} ${repair}` }];
    if (clear.some((trial) => lost(trial, "equal")))
      return [
        {
          id,
          status: "warn",
          message: `The add-on takes one time entry for another one when the two are equal in all but their ID. The work for the second one is missing. ${places} ${repair}`,
        },
      ];
    if (clear.length && clear.length === tried.length)
      return [
        {
          id,
          status: "pass",
          message:
            "The add-on keeps two time entries of one person with the same times apart, and an event that comes again adds no record.",
        },
      ];
    const why = !written
      ? `the check ${child.status}`
      : (trials.flatMap(problemsOf)[0] ??
        "no entry of this check made the add-on add a record");
    return [
      {
        id,
        status: "warn",
        message: `Nothing shows whether the add-on keeps two time entries of one person with the same start and end apart: ${why}. ${places} Test it with two such entries, and with an event that comes twice.`,
      },
    ];
  } finally {
    await removeFolder(scratch);
  }
}
