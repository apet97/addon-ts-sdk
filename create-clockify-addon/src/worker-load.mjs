/** Whether the jobs of a Worker still work, and stay below the limits of D1, in a workspace with many people. */
import { tableTexts } from "./cleanup.mjs";
import { changeTexts } from "./odd-names.mjs";
import { unmet } from "./traffic.mjs";

/** How many queries a Worker may send to D1 in one invocation, on the paid plan. A batch counts as one. */
const maxQueries = 1_000;
/**
 * So many runs may share the work of a job that the kit stops. That is enough for about 2,800 rows of `ctx.processRow`,
 * so with 300 people the limit only catches a job without an end. Each run takes some seconds here.
 */
const maxRuns = 20;
/** After this time on this machine the walk through a week starts no more jobs. One with much to do would take minutes. */
const weekMs = 30_000;
export const people = 300;
/** How many records of each kind a new person gets. */
const recordsEach = 2;
/** The start of the IDs that no other record of the emulator has. */
const prefix = "c0".repeat(4);
const number = (value) => value.toLocaleString("en-GB");
/** The kit's own notes about runs and deliveries. They change in each run, whatever the job does. */
const notes =
  /^clockify_(?:job_(?:leases|receipts|subjects)|webhook_leases|addon_(?:job_progress|request_budget|webhook_failures))$/;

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
 * What the jobs have done so far: every table and every record of Clockify, as one text. A job that writes the same rows
 * again does nothing new, so the number of a revision and the moment of a write, which is after `start`, count for nothing.
 */
export async function workDone(db, clock, start) {
  const tables = (await tableTexts(db)).filter(([name]) => !notes.test(name));
  // The add-on reads a time that is some milliseconds ahead of the emulator's clock.
  const end = clock.now() + 60_000;
  const moment = (text) => {
    const time = Number(text) || Date.parse(text);
    return time >= start && time <= end ? "now" : text;
  };
  return [...tables.flat(), JSON.stringify(clock.state)]
    .join("\n")
    .replace(/"revision":\d+/g, "")
    .replace(/\b\d{13}\b|\b\d{4}-\d\d-\d\dT[\d:.]+Z/g, moment);
}

/** When a run of the week started, as "on Tuesday at 14:00 UTC". */
const hourOf = (time) =>
  `on ${new Date(time).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" })} at ${new Date(time).toISOString().slice(11, 16)} UTC`;

/** The error of D1, and of SQLite in its place, for a query with too many parameters. */
const tooManyParameters = /too many SQL variables/i;

const inOneQuery =
  "Write the rows of many people with one ctx.db.atomic([…]), which counts as one query, and read them with one SELECT.";

/**
 * Let the jobs run in that workspace, and judge them. Each has its name and `worked`: whether it succeeded before, with
 * few people. `work` lets some of them run once and gives the runs of each. A job can have its work on one day of the week
 * only. So `week.next(step)` does the same for the schedules at another time of the week, `week.steps` times or until the
 * time is up, and the message says how far it came. `week.now()` is the time in the add-on, so that the message can say
 * when a job failed. `week` is missing when no job has a schedule.
 *
 * The kit stops a job before the limit of D1. That is right when the next runs do the rest, so such a job runs on as long
 * as each round does something new, which `done` tells. A job that only did the same again would never end. One more run
 * `withoutStop` shows how many queries it needs.
 */
export async function peopleCheck(jobs, work, { week, withoutStop, done }) {
  const id = "jobs.people";
  // `ends` holds the run that ended the work of a job each time, and `parts` the most runs that shared it.
  const all = jobs.map((job) => ({ ...job, runs: [], ends: [], parts: 1 }));
  /** Start one round of these jobs. It tells whether one of them ran. */
  const runOnce = async (some, start = () => work(some)) => {
    const rounds = await start();
    some.forEach(({ runs }, at) => runs.push(...rounds[at]));
    return rounds.some(({ length }) => length);
  };
  let repeated = [];
  let unfinished = [];
  /** Start the jobs, and those that the kit stops again until their work is done. */
  const toTheEnd = async (start) => {
    let at;
    const from = new Map(all.map((one) => [one, one.runs.length]));
    const since = (one) => one.runs.length - from.get(one);
    const stopped = () =>
      all.filter((one) => since(one) && one.runs.at(-1).atLimit);
    await runOnce(all, start);
    // A job that goes on moves the clock, and its work began before that.
    if (start) at = hourOf(week.now());
    let open = stopped();
    let before = open.length ? await done() : undefined;
    let again = false;
    // The schedules can start a job more than once in a round.
    for (
      let round = 1;
      !again && round < maxRuns && open.some((one) => since(one) < maxRuns);
      round++
    ) {
      const ran = await runOnce(open);
      open = stopped();
      const after = await done();
      again = !ran || after === before;
      before = after;
    }
    if (again) repeated = open;
    else unfinished = open;
    for (const one of all.filter(since)) {
      one.ends.push({ ...one.runs.at(-1), at });
      if (one.runs.slice(from.get(one)).some(({ atLimit }) => atLimit))
        one.parts = Math.max(one.parts, since(one));
    }
  };
  await toTheEnd();
  const until = performance.now() + weekMs;
  let seen = 0;
  while (
    seen < (week?.steps ?? 0) &&
    !repeated.length &&
    !unfinished.length &&
    performance.now() < until
  ) {
    const step = seen++;
    await toTheEnd(() => week.next(step));
  }
  if (repeated.length) await withoutStop(() => runOnce(repeated));
  const ran = all.filter(({ runs }) => runs.length);
  if (!ran.length)
    return {
      id,
      status: "skip",
      message: `No job ran in a workspace with ${people} people.`,
    };
  const found = ran
    .map((one) => {
      const { job, worked, runs, ends, parts } = one;
      const [most] = repeated.includes(one)
        ? runs.slice(-1)
        : runs.toSorted((a, b) => b.queries - a.queries);
      const failed = ends.find(
        ({ status, atLimit, calls }) =>
          status === "failed" && !atLimit && !unmet(calls),
      );
      const sum = runs.reduce((total, { queries }) => total + queries, 0);
      return {
        queries: most.queries,
        heavy: repeated.includes(one) || most.queries > maxQueries,
        unfinished: unfinished.includes(one),
        broke: worked && failed,
        inParts: runs.some(({ atLimit }) => atLimit),
        most: `${job} (${number(most.queries)} queries and ${number(most.calls.length)} requests)`,
        all: `${job} (${number(sum)} queries)`,
        parts: `${job} (${parts} runs)`,
        reason: `${job} (${failed?.reason})${failed?.at ? ` ${failed.at}` : ""}`,
        tooWide: tooManyParameters.test(failed?.reason),
      };
    })
    .sort((a, b) => b.queries - a.queries);
  const list = (kind, text) =>
    found
      .filter((one) => one[kind])
      .map((one) => one[text])
      .join(", ");
  const heavy = list("heavy", "most");
  const endless = list("unfinished", "all");
  const broken = list("broke", "reason");
  const wrong = [
    heavy &&
      `In a workspace with ${people} people, one run of these jobs sends too many queries to D1: ${heavy}. Cloudflare ends a Worker after ${number(maxQueries)}, and the next runs do not do the rest. ${inOneQuery} Or do a part in each run: ctx.processRow and ctx.deliver know what is done, and any other job stores how far it came.`,
    endless &&
      `In a workspace with ${people} people, these jobs did not end within ${maxRuns} runs, the most that this check waits for: ${endless}. The kit stops each run before the ${number(maxQueries)} queries that Cloudflare allows, and a Worker starts the next one after five minutes at the earliest. ${inOneQuery} A job that does a part in each run leaves out what an earlier run has done.`,
    broken &&
      `These jobs work with a few people and fail with ${people}: ${broken}.${found.some(({ broke, tooWide }) => broke && tooWide) ? " D1 takes at most 100 parameters in one query." : ""}`,
  ].filter(Boolean);
  if (wrong.length) return { id, status: "fail", message: wrong.join(" ") };
  const inParts = list("inParts", "parts");
  const missed = all
    .filter(({ runs }) => !runs.length)
    .map(({ job }) => job)
    .join(", ");
  return {
    id,
    status: "pass",
    message: [
      `In a workspace with ${people} people, each run of a job sends at most ${number(maxQueries)} queries to D1. The most: ${found[0].most}.`,
      week &&
        (seen < week.steps
          ? `The schedules ran at ${seen} of the ${week.steps} ${week.unit}s of a week, because this check takes at most ${weekMs / 1_000} seconds for them. Test a job that has more to do at another time yourself.`
          : `The schedules ran at each ${week.unit} of a week.`),
      inParts &&
        `The kit stopped these before that, and their next runs did the rest: ${inParts}.`,
      missed && `These did not run there: ${missed}.`,
    ]
      .filter(Boolean)
      .join(" "),
  };
}
