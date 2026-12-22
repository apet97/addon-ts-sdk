/** Whether the jobs of a Worker still work, and stay below the limits of D1, in a workspace with many people. */
import { changeTexts } from "./odd-names.mjs";
import { unmet } from "./traffic.mjs";

/** How many queries a Worker may send to D1 in one invocation, on the paid plan. A batch counts as one. */
const maxQueries = 1_000;
export const people = 300;
/** How many records of each kind a new person gets. */
const recordsEach = 2;
/** The start of the IDs that no other record of the emulator has. */
const prefix = "c0".repeat(4);
const number = (value) => value.toLocaleString("en-GB");

/** The same database, with `note()` called for each query that it gets. `atomic` sends one batch. */
export function countedDatabase(db, note) {
  const counted = (send) => (statements) => {
    note();
    return send(statements);
  };
  return { ...db, run: counted(db.run), atomic: counted(db.atomic) };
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
 * The verdict about the jobs in that workspace. Each has its name, its `runs` there, `worked`: whether it succeeded
 * before, with few people, and `kept` when it is the job with which the SDK keeps a projection. Most queries of that one
 * are the SDK's own, so their number is a warning.
 */
export function peopleCheck(jobs) {
  const id = "jobs.people";
  const ran = jobs
    .filter(({ runs }) => runs.length)
    .map(({ job, kept, runs, worked }) => {
      const [most] = runs.toSorted((a, b) => b.queries - a.queries);
      const { status, calls, reason } = runs.at(-1);
      return {
        kept,
        queries: most.queries,
        broke: worked && status === "failed" && !unmet(calls),
        text: `${job} (${number(most.queries)} queries and ${number(most.calls.length)} requests)`,
        failed: `${job} (${reason})`,
      };
    })
    .sort((a, b) => b.queries - a.queries);
  if (!ran.length)
    return {
      id,
      status: "skip",
      message: `No job ran in a workspace with ${people} people.`,
    };
  const heavy = ran.filter((one) => !one.kept && one.queries > maxQueries);
  const broken = ran.filter(({ broke }) => broke);
  const slow = ran.filter(({ kept, queries }) => kept && queries > maxQueries);
  const wrong = [
    heavy.length &&
      `In a workspace with ${people} people, one run of these jobs sends too many queries to D1: ${heavy.map(({ text }) => text).join(", ")}. Cloudflare ends a Worker after ${number(maxQueries)}, so the rest of the work is not done. Write the rows of many people with one ctx.db.atomic([…]), which counts as one query, read them with one SELECT, or do a part in each run and store how far it came.`,
    broken.length &&
      `These jobs work with a few people and fail with ${people}: ${broken.map(({ failed }) => failed).join(", ")}. D1 takes at most 100 parameters in one query.`,
  ].filter(Boolean);
  const noted = slow.length
    ? [
        `The SDK's own job for a projection sends more than ${number(maxQueries)} queries to D1 in a workspace with ${people} people: ${slow.map(({ text }) => text).join(", ")}. Cloudflare ends a Worker there. Your handlers of the projection run in this job too, so write their rows with one ctx.db.atomic([…]). For the SDK's part take a newer version of @apet97/clockify-addon-sdk, or the runtime node.`,
      ]
    : [];
  if (wrong.length || noted.length)
    return {
      id,
      status: wrong.length ? "fail" : "warn",
      message: [...wrong, ...noted].join(" "),
    };
  const missed = jobs.filter(({ runs }) => !runs.length);
  return {
    id,
    status: "pass",
    message: `In a workspace with ${people} people, each run of a job sends at most ${number(maxQueries)} queries to D1. The most: ${ran[0].text}.${missed.length ? ` These did not run there: ${missed.map(({ job }) => job).join(", ")}.` : ""}`,
  };
}
