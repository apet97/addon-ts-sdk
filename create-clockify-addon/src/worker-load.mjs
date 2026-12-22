/** Whether the jobs of a Worker still work, and stay below the limits of D1, in a workspace with many people. */
import { changeTexts } from "./odd-names.mjs";
import { unmet } from "./traffic.mjs";

/** How many queries a Worker may send to D1 in one invocation, on the paid plan. A batch counts as one. */
const maxQueries = 1_000;
/** So many runs may share the work of a job that the kit stops. */
const maxRuns = 6;
export const people = 300;
/** How many records of each kind a new person gets. */
const recordsEach = 2;
/** The start of the IDs that no other record of the emulator has. */
const prefix = "c0".repeat(4);
const number = (value) => value.toLocaleString("en-GB");

/**
 * The same database, with `note()` called for each query that it gets. `atomic` sends one batch. The kit counts the
 * queries too, and stops a job before the limit of D1. It stops none while `act` of `withoutStop` runs.
 */
export function countedDatabase(db, note) {
  let stops = true;
  const counted = (send) => (statements) => {
    note();
    return send(statements);
  };
  return {
    db: {
      ...db,
      run: counted(db.run),
      atomic: counted(db.atomic),
      ...(db.queries && { queries: () => (stops ? db.queries() : 0) }),
    },
    async withoutStop(act) {
      stops = false;
      try {
        return await act();
      } finally {
        stops = true;
      }
    },
  };
}

/** Fill the workspace up to 300 people. Each new one is a copy of somebody who is there, with that person's latest records. */
export function addPeople({ state, userId: owner }) {
  let next = 0;
  const newId = () => prefix + (next++).toString(16).padStart(16, "0");
  const active = state.users.filter(
    ({ memberships }) => memberships?.[0]?.membershipStatus === "ACTIVE",
  );
  const members = active.filter(
    ({ id, roles }) => id !== owner && !roles?.length,
  );
  const models = members.length ? members : active;
  const tables = Object.values(state).filter(
    (rows) => Array.isArray(rows) && rows !== state.users,
  );
  const latest = new Map(
    models.map(({ id }) => [
      id,
      tables.map((rows) =>
        rows.filter((row) => row?.id && row.userId === id).slice(-recordsEach),
      ),
    ]),
  );
  for (let at = 0; models.length && state.users.length < people; at++) {
    const model = models[at % models.length];
    const id = newId();
    const copy = (row) =>
      changeTexts(structuredClone(row), (_, text) =>
        text === model.id ? id : text,
      );
    state.users.push({
      ...copy(model),
      name: `Person ${at + 1}`,
      email: `${id}@example.invalid`,
    });
    latest.get(model.id).forEach((rows, table) => {
      for (const row of rows) tables[table].push({ ...copy(row), id: newId() });
    });
  }
}

/**
 * Let the jobs run in that workspace, and judge them. Each has its name and `worked`: whether it succeeded before, with
 * few people. `work` lets some of them run once and gives the runs of each.
 *
 * The kit stops a job before the limit of D1. That is right when the next runs do the rest, so such a job runs until it
 * ends. One that does not end starts over each time, or spends its queries on what it has done already. A last run
 * `withoutStop` shows how many queries it needs.
 */
export async function peopleCheck(jobs, work, withoutStop) {
  const id = "jobs.people";
  const all = jobs.map((job) => ({ ...job, runs: [] }));
  const runOnce = async (some) => {
    const rounds = await work(some);
    some.forEach(({ runs }, at) => runs.push(...rounds[at]));
  };
  const stopped = () => all.filter(({ runs }) => runs.at(-1)?.atLimit);
  await runOnce(all);
  for (let count = 1; count < maxRuns && stopped().length; count++)
    await runOnce(stopped());
  const endless = stopped();
  if (endless.length) await withoutStop(() => runOnce(endless));
  const ran = all.filter(({ runs }) => runs.length);
  if (!ran.length)
    return {
      id,
      status: "skip",
      message: `No job ran in a workspace with ${people} people.`,
    };
  const found = ran
    .map((one) => {
      const { job, worked, runs } = one;
      const last = runs.at(-1);
      const neverEnds = endless.includes(one);
      const [most] = neverEnds
        ? [last]
        : runs.toSorted((a, b) => b.queries - a.queries);
      return {
        job,
        queries: most.queries,
        inParts: !neverEnds && runs.some(({ atLimit }) => atLimit),
        heavy: neverEnds || most.queries > maxQueries,
        broke:
          worked &&
          last.status === "failed" &&
          !last.atLimit &&
          !unmet(last.calls),
        text: `${job} (${number(most.queries)} queries and ${number(most.calls.length)} requests)`,
        failed: `${job} (${last.reason})`,
      };
    })
    .sort((a, b) => b.queries - a.queries);
  const heavy = found.filter((one) => one.heavy);
  const broken = found.filter(({ broke }) => broke);
  const wrong = [
    heavy.length &&
      `In a workspace with ${people} people, one run of these jobs sends too many queries to D1: ${heavy.map(({ text }) => text).join(", ")}. Cloudflare ends a Worker after ${number(maxQueries)}, and the next runs do not do the rest. Write the rows of many people with one ctx.db.atomic([…]), which counts as one query, and read them with one SELECT. Or do a part in each run: ctx.processRow and ctx.deliver know what is done, and any other job stores how far it came.`,
    broken.length &&
      `These jobs work with a few people and fail with ${people}: ${broken.map(({ failed }) => failed).join(", ")}. D1 takes at most 100 parameters in one query.`,
  ].filter(Boolean);
  if (wrong.length) return { id, status: "fail", message: wrong.join(" ") };
  const inParts = found.filter((one) => one.inParts);
  const missed = all.filter(({ runs }) => !runs.length);
  const names = (list) => list.map(({ job }) => job).join(", ");
  return {
    id,
    status: "pass",
    message: [
      `In a workspace with ${people} people, each run of a job sends at most ${number(maxQueries)} queries to D1. The most: ${found[0].text}.`,
      inParts.length &&
        `The kit stopped these before that, and their next runs did the rest: ${names(inParts)}.`,
      missed.length && `These did not run there: ${names(missed)}.`,
    ]
      .filter(Boolean)
      .join(" "),
  };
}
