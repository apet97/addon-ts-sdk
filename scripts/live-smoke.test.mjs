// Runs each scenario of the live smoke run against the testkit's twin of Clockify, so that a scenario works before
// somebody spends time on it in a real workspace. Needs a built kit and PostgreSQL.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runScenario } from "./live-smoke/run.mjs";
import { scenarios } from "./live-smoke/scenarios.mjs";
import { twinStage } from "./live-smoke/twin.mjs";

async function onTwin(t, example, work) {
  const requests = [];
  const stage = await twinStage(example, {
    onRequest: (request) => requests.push(request),
  });
  const log = (line) => t.diagnostic(line);
  try {
    await work(stage, { requests, log: { log, error: log } });
  } finally {
    await stage.close();
  }
  assert.equal(process.exitCode, undefined, "A record of the run stayed.");
}

for (const [example, scenario] of Object.entries(scenarios))
  test(`${example} passes against the twin`, (t) =>
    onTwin(t, example, async (stage, options) => {
      await runScenario(scenario, stage, options);
      assert.deepEqual(
        options.requests.filter(({ verified }) => !verified),
        [],
      );
    }));

for (const [how, end] of [
  ["fails", ({ fail }) => fail(new Error("This step fails."))],
  // It waits until somebody presses Ctrl+C.
  ["is stopped", ({ stop }) => stop(new Error("This step fails."))],
])
  test(`a run that ${how} deletes its records`, (t) =>
    onTwin(t, "short-entries", async (stage, options) => {
      let stop;
      const stopped = new Promise((_, reject) => (stop = reject));
      let made;
      const run = ({ project, entry }) =>
        new Promise((_, fail) => {
          made = project;
          entry.create(60).then(() => end({ fail, stop }));
        });
      await assert.rejects(
        runScenario({ client: true, run }, stage, { ...options, stopped }),
        { message: "This step fails." },
      );
      for (const kind of ["projects", "clients"]) {
        const list = await stage.fetch(
          new Request(
            `${stage.api}/workspaces/${stage.workspaceId}/${kind}?page-size=200`,
          ),
        );
        const names = (await list.json()).map(({ name }) => name);
        assert.ok(made.name.startsWith("zz-live-smoke"));
        assert.ok(!names.includes(made.name), kind);
      }
    }));
