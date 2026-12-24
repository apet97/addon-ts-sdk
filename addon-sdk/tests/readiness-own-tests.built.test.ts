import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkAddonReadiness } from "create-clockify-addon";
import { expect, it, onTestFinished, vi } from "vitest";
import { generated, handlerFile, ready, readinessTimeoutMs } from "./readiness-projects";

/** Stores the people of the workspace, but only for a caller who knows the key, so the run of `--ready` stores none. */
const spec = {
  specVersion: 2,
  key: "roster",
  name: "Roster",
  runtime: "node",
  store: "sqlite",
  actions: {
    collect: { calledBy: "A script of the team calls it.", body: { key: "string" } },
  },
  jobs: { roster: { concurrency: "one-per-workspace", uses: ["users.list"] } },
  migrations: [
    {
      version: 1,
      statements: ["CREATE TABLE people (workspace_id TEXT NOT NULL, person_id TEXT NOT NULL)"],
    },
  ],
} as const;

const handlers = {
  "src/handlers/actions.collect.ts": handlerFile(
    "Action",
    "actions.collect",
    `if (ctx.body.key !== "winter") return { started: false };
  const { status } = await ctx.jobs.start("roster", { subjectId: "all" });
  return { started: status === "started" };`,
  ),
  "src/handlers/jobs.roster.ts": handlerFile(
    "Job",
    "jobs.roster",
    `for (const { id } of await listAll(ctx.clockify.users.list, { "include-roles": false }))
    await ctx.db.run({
      sql: "INSERT INTO people (workspace_id, person_id) VALUES (?, ?)",
      params: [ctx.workspaceId, id ?? ""],
    });`,
    'import { listAll } from "@apet97/clockify-addon-sdk/define";\n',
  ),
};

const test = `import assert from "node:assert/strict";
import { test } from "node:test";
import { fillWorkspace } from "@apet97/clockify-addon-sdk/testing";
import { startTwin } from "./twin.js";

test("stores the people and removes them", async (t) => {
  const twin = await startTwin(t);
  fillWorkspace(twin.clock, ["users.list"]);
  const body = { key: "winter" };
  assert.equal((await twin.call("/actions/collect", { method: "POST", body })).status, 200);
  assert.equal(await twin.finished("all"), "succeeded");
  await twin.clock.sendLifecycle("DELETED");
});
`;

it(
  "ends the warnings about a job, a list and a table when a test of the project shows them",
  async () => {
    const check = (files: Record<string, string>) =>
      ready(spec, async (at) => {
        for (const [name, text] of Object.entries(files)) await writeFile(at(name), text);
      });
    const [without, shown] = await Promise.all([
      check(handlers),
      check({ ...handlers, "tests/roster.test.ts": test }),
    ]);
    const parts = {
      "jobs.work": "roster",
      "lists.complete": "users.list",
      "lifecycle.cleanup": "people",
    };
    for (const [id, name] of Object.entries(parts)) {
      expect(without.found(id)).toMatchObject({
        status: "warn",
        message: expect.stringContaining(name),
      });
      expect(shown.found(id)).toMatchObject({
        status: "pass",
        message: expect.stringMatching(
          new RegExp(`only (in )?the project's own tests.*: ${name}\\.$`),
        ),
      });
    }
    // An add-on that only reads does its work in the job.
    expect(without.found("work.seen")?.status).toBe("warn");
    expect(shown.found("work.seen")?.status).toBe("pass");
    expect(shown.report.checks.filter(({ status }) => status === "fail")).toEqual([]);
  },
  readinessTimeoutMs,
);

it(
  "tells a check that waits for the tests of the project, also when these cannot start",
  async () => {
    const { directory, at } = await generated(spec);
    for (const [name, text] of Object.entries(handlers)) await writeFile(at(name), text);
    onTestFinished(() => void vi.unstubAllEnvs());
    const told: string[] = [];
    const { checks } = await checkAddonReadiness({
      directory,
      audit: false,
      planted: false,
      onCheck({ id }) {
        told.push(id);
        // The add-on has run now. The watch of the tests needs a temporary folder.
        if (id === "manifest") vi.stubEnv("TMPDIR", join(directory, "missing"));
      },
    });
    expect(checks.find(({ id }) => id === "runtime")?.message).toContain("ENOENT");
    expect(checks.map(({ id }) => id)).toContain("jobs.work");
    expect(told.toSorted()).toEqual(checks.map(({ id }) => id).toSorted());
  },
  readinessTimeoutMs,
);
