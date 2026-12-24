import { writeFile } from "node:fs/promises";
import { beforeEach, expect, it } from "vitest";
import { handlerFile, ready, readinessTimeoutMs, steadyWalk } from "./readiness-projects";

beforeEach(steadyWalk);

/** A Worker that stores the people of the workspace each day. */
const spec = {
  specVersion: 2,
  key: "people-list",
  name: "People list",
  runtime: "worker",
  store: "d1",
  jobs: { store: { concurrency: "one-per-workspace", every: "day", uses: ["users.list"] } },
  migrations: [
    {
      version: 1,
      statements: [
        "CREATE TABLE people (workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, seen_at INTEGER, PRIMARY KEY (workspace_id, user_id))",
      ],
    },
  ],
} as const;

/** Check the add-on with a job that stores `people` with `write`, each day or as often as `every` says. */
async function peopleCheck(write: string, every = "day") {
  const jobs = { store: { ...spec.jobs.store, every } };
  const { found } = await ready({ ...spec, jobs }, (at) =>
    writeFile(
      at("src/handlers/jobs.store.ts"),
      handlerFile(
        "Job",
        "jobs.store",
        `const people = await listAll(ctx.clockify.users.list, {});
  const statements = people.map(({ id, name }) => ({
    sql: "INSERT INTO people (workspace_id, user_id, name) VALUES (?, ?, ?) ON CONFLICT (workspace_id, user_id) DO UPDATE SET name = excluded.name",
    params: [ctx.workspaceId, id, name ?? ""],
  }));
  ${write}`,
        'import { listAll } from "@apet97/clockify-addon-sdk/define";\n',
      ),
    ),
  );
  expect(found("jobs.schedules")?.status).toBe("pass");
  return found("jobs.people");
}

it(
  "fails a job of a Worker that D1 stops in a workspace with 300 people",
  async () => {
    const [batch, each, wide] = await Promise.all([
      peopleCheck("await ctx.db.atomic(statements);"),
      peopleCheck(
        "for (const statement of statements)\n    for (let turn = 0; turn < 4; turn++) await ctx.db.run(statement);",
      ),
      peopleCheck(`await ctx.db.run({
    sql: \`DELETE FROM people WHERE workspace_id = ? AND user_id NOT IN (\${people.map(() => "?").join(", ")})\`,
    params: [ctx.workspaceId, ...people.map(({ id }) => id)],
  });`),
    ]);
    expect(batch).toMatchObject({
      status: "pass",
      message: expect.stringMatching(/at most 1,000 queries to D1\. The most: store \(\d+ quer/),
    });
    expect(each).toMatchObject({
      status: "fail",
      message: expect.stringMatching(/too many queries to D1: store \(1,2\d\d queries and /),
    });
    expect(wide).toMatchObject({
      status: "fail",
      message: expect.stringMatching(
        /work with a few people and fail with 300: store \(.*SQL.*\. D1 takes at most 100 parameters/,
      ),
    });
  },
  readinessTimeoutMs,
);

it(
  "warns about a job that asks once for each person and would start over in each run with 2,000 people",
  async () => {
    const [over, goesOn] = await Promise.all([
      peopleCheck(`for (const { email } of people) await ctx.clockify.users.list({ email });
  await ctx.db.atomic(statements);`),
      peopleCheck(
        `const from = (await ctx.storage.get<number>("place", "next"))?.value ?? 0;
  for (const [at, { email }] of people.entries())
    if (at >= from) {
      await ctx.clockify.users.list({ email });
      await ctx.storage.put("place", "next", at + 1);
    }
  await ctx.storage.delete("place", "next");`,
        "5 minutes",
      ),
    ]);
    expect(over).toMatchObject({
      status: "warn",
      message: expect.stringMatching(
        /^In a workspace with 2,000 people these jobs would not come to their end: store \(3\d\d queries and 30\d requests with 300\)\. .* each run of a job sends at most 1,000 queries/,
      ),
    });
    expect(goesOn).toMatchObject({ status: "pass" });
  },
  readinessTimeoutMs,
);

it(
  "warns about such a job also when it has its work at one hour of the week only",
  async () => {
    expect(
      await peopleCheck(
        `const now = new Date(ctx.now());
  if (now.getUTCDay() !== 1 || now.getUTCHours() !== 9) return;
  for (const { email } of people) await ctx.clockify.users.list({ email });
  await ctx.db.atomic(statements);`,
        "hour",
      ),
    ).toMatchObject({
      status: "warn",
      message: expect.stringMatching(
        /^In a workspace with 2,000 people these jobs would not come to their end: store \(3\d\d queries /,
      ),
    });
  },
  readinessTimeoutMs,
);

it(
  "passes a job that needs fourteen runs, and fails one that does the same rows again in each run",
  async () => {
    const [parts, again] = await Promise.all([
      // The handler catches the error of the stop, so it ends as if it had done all.
      peopleCheck(`for (const { sql, params } of statements) {
    const rowKey = params[1];
    await ctx.processRow({
      rowKey,
      marker: rowKey,
      async send(marker) {
        for (let turn = 0; turn < 37; turn++) await ctx.db.run({ sql, params });
        return { status: "created", value: { id: marker } };
      },
    }).catch(() => undefined);
  }`),
      // Each run writes other times and revisions into the rows of the run before.
      peopleCheck(`for (const { id, name } of people) {
    await ctx.storage.put("seen", id, { at: ctx.now() });
    for (let turn = 0; turn < 3; turn++)
      await ctx.db.run({
        sql: "INSERT INTO people (workspace_id, user_id, name, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, user_id) DO UPDATE SET name = excluded.name, seen_at = excluded.seen_at",
        params: [ctx.workspaceId, id, name ?? "", ctx.now()],
      });
  }`),
    ]);
    expect(parts).toMatchObject({
      status: "pass",
      message: expect.stringMatching(/ their next runs did the rest: store \(1[3-6] runs\)\.$/),
    });
    expect(again).toMatchObject({
      status: "fail",
      message: expect.stringMatching(
        /to D1: store \(1,\d\d\d queries .*the next runs do not do the rest/,
      ),
    });
  },
  readinessTimeoutMs,
);

it(
  "fails a job of a Worker that has too much to do on one day of the week only",
  async () => {
    // The day is three days after the first run with all the people, whatever day the test runs on. So the round that
    // comes before the week never meets it.
    const onOneDay = (statement: string, every = "hour") =>
      peopleCheck(
        `const day = new Date(ctx.now()).getUTCDay();
  const first = await ctx.storage.get<number>("day", "first");
  if (!first && people.length >= 300) await ctx.storage.put("day", "first", day);
  if (first && day === (first.value + 3) % 7) ${statement}`,
        every,
      );
    const oneByOne =
      "for (const statement of statements)\n    for (let turn = 0; turn < 4; turn++) await ctx.db.run(statement);";
    const [batch, each, daily, wide] = await Promise.all([
      onOneDay("await ctx.db.atomic(statements);"),
      onOneDay(oneByOne),
      // The next run of a daily job comes on a day without that work, so it does not do the rest.
      onOneDay(oneByOne, "day"),
      onOneDay(`await ctx.db.run({
    sql: \`DELETE FROM people WHERE workspace_id = ? AND user_id NOT IN (\${people.map(() => "?").join(", ")})\`,
    params: [ctx.workspaceId, ...people.map(({ id }) => id)],
  });`),
    ]);
    expect(batch).toMatchObject({
      status: "pass",
      message: expect.stringMatching(
        / The schedules ran at (each|\d+ of the 168) hours? of a week/,
      ),
    });
    for (const check of [each, daily])
      expect(check).toMatchObject({
        status: "fail",
        message: expect.stringMatching(/too many queries to D1: store \(1,2\d\d queries and /),
      });
    expect(wide).toMatchObject({
      status: "fail",
      message: expect.stringMatching(
        /work with a few people and fail with 300: store \(.*SQL.* on \w+day at \d\d:00 UTC\. D1 takes at most 100 parameters/,
      ),
    });
  },
  readinessTimeoutMs,
);
