/** Whether the jobs of a Worker still work, and stay below the limits of D1, in a workspace with many people. */
import { tableTexts } from "./cleanup.mjs";
import { changeTexts } from "./odd-names.mjs";
import { unmet } from "./traffic.mjs";

/**
 * How many queries a Worker may send to D1 in one invocation on the free plan. A batch counts as one. The paid plan allows
 * more, but nothing tells the kit which plan the operator has, so it counts with these.
 */
const maxQueries = 1_000;
/**
 * So many runs may share the work of a job that the kit stops. That is enough for about 2,800 rows of `ctx.processRow`,
 * so with 300 people the limit only catches a job without an end. Each run takes some seconds here.
 */
const maxRuns = 20;
/** After this time on this machine the walk through a week starts no more jobs. One with much to do would take minutes. */
const weekMs = 30_000;
const hourMs = 3_600_000;
const dayMs = 24 * hourMs;
const weekDays = 7;
/**
 * The hours of a day in the order in which the walk visits them, in UTC, which is the zone of the emulated people. On a
 * busy machine it comes to a few of them only. So the start of work, of the day and of the evening come first, and each
 * later hour is in the largest gap.
 */
const hours = [
  ...[9, 0, 17, 13, 5, 21, 3, 11, 15, 19, 7, 23, 1],
  ...[8, 10, 12, 14, 16, 18, 20, 22, 2, 4, 6],
];
export const weekHours = weekDays * hours.length;
/**
 * A job goes on at its next start while a run sends so much more than each one before. A job that sends a little more
 * each time so uses up the walk after some starts.
 */
const rise = 1.1;
export const people = 300;
/** A large workspace. Nobody waits here for that many people: the kit stops a job as early as if they were there. */
const manyPeople = 2_000;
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
 * queries too, and stops a job before the limit of D1. It stops none while `act` of `withoutStop` runs, and while `act`
 * of `asIf` runs each query counts so many `times` for it.
 */
export function countedDatabase(db, note) {
  let times = 1;
  /** Let one query count as `each` for the kit while `act` runs. */
  const counting = async (each, act) => {
    times = each;
    try {
      return await act();
    } finally {
      times = 1;
    }
  };
  const counted = (send) => (statements) => {
    note();
    return send(statements);
  };
  return {
    db: {
      ...db,
      run: counted(db.run),
      atomic: counted(db.atomic),
      ...(db.queries && { queries: () => db.queries() * times }),
    },
    withoutStop: (act) => counting(0, act),
    asIf: counting,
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

/**
 * When a step of the walk through a week after `now` starts. The clock only goes ahead. So seven steps see one hour on
 * each day, from Monday on, and the next seven see the next one of `hours`.
 */
export function weekStep(step, now) {
  const today = Math.floor(now / dayMs) * dayMs;
  // The first day of 1970 was a Thursday, which is three days after a Monday.
  const monday = today + (weekDays - ((today / dayMs + 3) % weekDays)) * dayMs;
  return monday + step * dayMs + hours[Math.floor(step / weekDays)] * hourMs;
}

/**
 * When a step of that walk starts for jobs that run once a day. Such a job has no hour of its own, so one step is 25
 * hours, which is also enough after a run that went on. The first step is at the first of `hours`, so the seventh one is
 * before midnight and no day is left out.
 */
export function dayStep(step, now) {
  const first = Math.ceil((now + 25 * hourMs) / dayMs) * dayMs;
  return first + hours[0] * hourMs + step * 25 * hourMs;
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
 * time is up, and the message says how far it came. `week.follow()` does it for the next start after that one: a job that
 * shares its work between runs can do more there. `week.now()` is the time in the add-on, so that the message can say
 * when a job failed, and `week.again(time)` starts the schedules at the same hour of a later week. `week` is missing when
 * no job has a schedule.
 *
 * The kit stops a job before the limit of D1. That is right when the next runs do the rest, so such a job runs on as long
 * as each round does something new, which `done` tells. A job that only did the same again would never end. One more run
 * `withoutStop` shows how many queries it needs.
 *
 * A job that fits here can still never end in a larger workspace. So a job that sends about one query for each person
 * runs once more `asIf` each query was as many as `manyPeople` need. That tells whether its next runs would do the rest.
 * It starts at the hour of the week at which it sent the most, because at another one it can have nothing to do.
 */
export async function peopleCheck(
  jobs,
  work,
  { week, withoutStop, asIf, done },
) {
  const id = "jobs.people";
  // `ends` holds the run that ended the work of a job each time, and `parts` the most runs that shared it. `top` is the
  // most queries of one run, and `topAt` when it ran.
  const all = jobs.map((job) => ({
    ...job,
    runs: [],
    ends: [],
    parts: 1,
    top: -1,
    topAt: undefined,
  }));
  /** Start one round of these jobs. It tells whether one of them ran. */
  const runOnce = async (some, start = () => work(some)) => {
    const rounds = await start();
    some.forEach((one, at) => {
      one.runs.push(...rounds[at]);
      const top = Math.max(-1, ...rounds[at].map(({ queries }) => queries));
      if (top > one.top) Object.assign(one, { top, topAt: week?.now() });
    });
    return rounds.some(({ length }) => length);
  };
  let repeated = [];
  let unfinished = [];
  /** Start the jobs, and those that the kit stops again until their work is done. */
  const toTheEnd = async (start, some = all) => {
    let at;
    const from = new Map(all.map((one) => [one, one.runs.length]));
    const since = (one) => one.runs.length - from.get(one);
    const stopped = () =>
      some.filter((one) => since(one) && one.runs.at(-1).atLimit);
    await runOnce(some, start);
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
    for (const one of some.filter(since)) {
      one.ends.push({ ...one.runs.at(-1), at });
      if (one.runs.slice(from.get(one)).some(({ atLimit }) => atLimit))
        one.parts = Math.max(one.parts, since(one));
    }
  };
  await toTheEnd();
  const until = performance.now() + weekMs;
  const goesOn = () =>
    !repeated.length && !unfinished.length && performance.now() < until;
  const most = new Map();
  /** Whether a job sent clearly more queries in its last runs than ever before. */
  const rose = () =>
    all.filter((one) => {
      const before = most.get(one) ?? 0;
      const now = Math.max(before, ...one.runs.map(({ queries }) => queries));
      most.set(one, now);
      return now > before * rise;
    }).length > 0;
  rose();
  let seen = 0;
  while (seen < (week?.steps ?? 0) && goesOn()) {
    const step = seen++;
    await toTheEnd(() => week.next(step));
    while (rose() && goesOn()) await toTheEnd(() => week.follow());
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
      const [top] = repeated.includes(one)
        ? runs.slice(-1)
        : runs.toSorted((a, b) => b.queries - a.queries);
      const failed = ends.find(
        ({ status, atLimit, calls }) =>
          status === "failed" && !atLimit && !unmet(calls),
      );
      const sum = runs.reduce((total, { queries }) => total + queries, 0);
      return {
        job,
        queries: top.queries,
        heavy: repeated.includes(one) || top.queries > maxQueries,
        unfinished: unfinished.includes(one),
        broke: worked && failed,
        inParts: runs.some(({ atLimit }) => atLimit),
        most: `${job} (${number(top.queries)} queries and ${number(top.calls.length)} requests)`,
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
      `In a workspace with ${people} people, one run of these jobs sends too many queries to D1: ${heavy}. Cloudflare ends a Worker after ${number(maxQueries)} on the free plan, the kit stops before that on each plan, and the next runs do not do the rest. ${inOneQuery} Or do a part in each run: ctx.processRow and ctx.deliver know what is done, and any other job stores how far it came.`,
    endless &&
      `In a workspace with ${people} people, these jobs did not end within ${maxRuns} runs, the most that this check waits for: ${endless}. The kit stops each run before the ${number(maxQueries)} queries that Cloudflare allows on the free plan, and a Worker starts the next one after five minutes at the earliest. ${inOneQuery} A job that does a part in each run leaves out what an earlier run has done.`,
    broken &&
      `These jobs work with a few people and fail with ${people}: ${broken}.${found.some(({ broke, tooWide }) => broke && tooWide) ? " D1 takes at most 100 parameters in one query." : ""}`,
  ].filter(Boolean);
  if (wrong.length) return { id, status: "fail", message: wrong.join(" ") };
  const inParts = list("inParts", "parts");
  const linear = ran.filter(
    ({ runs, parts }) =>
      parts === 1 && runs.some(({ queries }) => queries >= people / 2),
  );
  const large = [];
  const untried = [];
  for (const one of linear) {
    const { job, runs, topAt } = one;
    const from = runs.length;
    /** The schedules start every job, and only this one counts. */
    const again = async () => [(await week.again(topAt))[all.indexOf(one)]];
    repeated = [];
    await asIf(manyPeople / people, async () => {
      if (topAt !== undefined) await toTheEnd(again, [one]);
      // A form or an event starts this one.
      if (runs.length === from) await toTheEnd(undefined, [one]);
    });
    const late = runs.slice(from);
    if (!late.some((run) => run.atLimit || run.queries >= people / 2))
      untried.push(job);
    // The kit stops no query that the job itself sends, so a longer run does not show where it would break off.
    else if (
      repeated.length &&
      late.at(-1).queries <= (maxQueries * people) / manyPeople
    )
      large.push(job);
  }
  const tooLarge = found
    .filter(({ job }) => large.includes(job))
    .map(({ most }) => most.replace(/\)$/, ` with ${people})`))
    .join(", ");
  const missed = all
    .filter(({ runs }) => !runs.length)
    .map(({ job }) => job)
    .join(", ");
  return {
    id,
    // A job can have its work on one day only, and the first seven steps are the days.
    status: tooLarge || (week && seen < weekDays) ? "warn" : "pass",
    message: [
      tooLarge &&
        `In a workspace with ${number(manyPeople)} people these jobs would not come to their end: ${tooLarge}. The kit stops a run before the ${number(maxQueries)} queries that Cloudflare allows on the free plan, and the next one begins with the first person again or waits for the next period of the job. Do a part in each run: a projection keeps everybody's entries, ctx.processRow and ctx.deliver know what is done, and any other job stores how far it came and runs every 5 minutes. Ignore this when no workspace gets that large.`,
      `In a workspace with ${people} people, each run of a job sends at most ${number(maxQueries)} queries to D1. The most: ${found[0].most}.`,
      untried.length &&
        `The check did not try these with ${number(manyPeople)} people, because they had little to do when it started them once more: ${untried.join(", ")}. A job that asks once for each person and begins with the first one again after a stop would not come to its end there.`,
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
