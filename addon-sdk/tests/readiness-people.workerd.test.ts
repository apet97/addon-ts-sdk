import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { handlerFile, ready, readinessTimeoutMs } from "./readiness-projects";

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
        "CREATE TABLE people (workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (workspace_id, user_id))",
      ],
    },
  ],
} as const;

/** Check the add-on with a job that stores `people` with `write`. */
async function peopleCheck(write: string) {
  const { found } = await ready(spec, (at) =>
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
      message: expect.stringMatching(/work with a few people and fail with 300: store \(.*SQL/),
    });
  },
  readinessTimeoutMs,
);
