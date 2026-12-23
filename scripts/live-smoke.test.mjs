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
    ...scenarios[example],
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

test("the token step repeats a 401 and records how often, and repeats nothing else", (t) =>
  onTwin(t, "short-entries", async (stage, options) => {
    const { fetch } = stage;
    const token = "Clockify signs a token for the person who opens the page";
    const run = async (...refusals) => {
      stage.fetch = async (request) =>
        request.url.endsWith("/token") && refusals.length
          ? Response.json({ code: 4017 }, { status: refusals.shift() })
          : fetch(request);
      const steps = await runScenario(
        { run: async () => undefined },
        stage,
        options,
      );
      return steps.find(({ step }) => step === token);
    };
    const { tries, refusedWith } = await run(401, 401);
    assert.deepEqual({ tries, refusedWith }, { tries: 3, refusedWith: [4017] });
    assert.equal((await run()).tries, 1);
    await assert.rejects(run(403), /HTTP 403/);
  }));

test("long-entry-flag gets no event about an entry that is not of the run", (t) =>
  onTwin(t, "long-entry-flag", async (stage, options) => {
    const { run, ...scenario } = scenarios["long-entry-flag"];
    let sent;
    let tags;
    const beside = async (tools) => {
      const { clockify, project } = tools;
      const before = options.requests.length;
      // Another entry of 11 hours, which the add-on would tag.
      const other = await clockify("POST", "time-entries", {
        start: "2026-12-01T06:00:00Z",
        end: "2026-12-01T17:00:00Z",
        description: "Work of somebody",
        projectId: project.id,
      });
      sent = options.requests.length - before;
      await run(tools);
      ({ tagIds: tags } = await clockify("GET", `time-entries/${other.id}`));
    };
    await runScenario({ ...scenario, run: beside }, stage, options);
    // Nor a delivery that does not name its event or its entry.
    for (const body of ["{}", "null", "no JSON"]) {
      const { status } = await stage.visit(
        new Request(`${stage.url}/webhooks/new-time-entry`, {
          method: "POST",
          body,
        }),
      );
      assert.equal(status, 205, body);
    }
    assert.equal(sent, 0);
    assert.deepEqual(tags ?? [], []);
  }));

/** Let the twin answer a GET of a list with other people or more records. */
const answers = (stage, path, change) => {
  const { fetch } = stage;
  stage.fetch = async (request) => {
    const response = await fetch(request.clone());
    return request.method === "GET" &&
      new URL(request.url).pathname.endsWith(path)
      ? Response.json(change(await response.json()))
      : response;
  };
};
const submissions = (stage) => {
  const sent = [];
  const { fetch } = stage;
  stage.fetch = (request) => {
    if (/approval-requests/.test(request.url) && request.method !== "GET")
      sent.push(request.method);
    return fetch(request);
  };
  return sent;
};

for (const notice of ["approval", "alerts", "reminders"])
  test(`client-approval submits nothing while one person has the notice ${notice} on`, (t) =>
    onTwin(t, "client-approval", async (stage, options) => {
      const sent = submissions(stage);
      answers(stage, "/users", ([person]) => [
        person,
        { ...person, settings: { ...person.settings, [notice]: true } },
      ]);
      const steps = await runScenario(
        scenarios["client-approval"],
        stage,
        options,
      );
      assert.deepEqual(
        steps.filter(({ skipped }) => skipped).map(({ skipped }) => skipped),
        ["Email notices are on for 1 of 2 people, so Clockify could send one."],
      );
      assert.deepEqual(sent, []);
    }));

test("client-approval takes a week without other time, and submits nothing when time appears in it", (t) =>
  onTwin(t, "client-approval", async (stage, options) => {
    const { start, ...scenario } = scenarios["client-approval"];
    const sent = submissions(stage);
    const api = `${stage.api}/workspaces/${stage.workspaceId}`;
    const busy = async (at) => {
      const response = await stage.fetch(
        new Request(`${api}/time-entries`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            start: new Date(at).toISOString().replace(".000", ""),
            end: new Date(at + 3_600_000).toISOString().replace(".000", ""),
            description: "Work of the person",
          }),
        }),
      );
      assert.ok(response.ok, await response.text());
    };
    const run = runScenario(
      {
        ...scenario,
        async start(tools) {
          const first = await start(tools);
          await busy(first);
          const second = await start(tools);
          assert.equal(first - second, 7 * 86_400_000);
          await busy(second + 86_400_000);
          return second;
        },
      },
      stage,
      options,
    );
    await assert.rejects(run, /The week has 1 other records/);
    assert.deepEqual(sent, []);
  }));

test("client-approval withdraws its request when the run fails after the submission", (t) =>
  onTwin(t, "client-approval", async (stage, options) => {
    const sent = submissions(stage);
    const { visit } = stage;
    stage.visit = (request) => {
      if (request.headers.has("x-addon-link")) throw new Error("No link.");
      return visit(request);
    };
    const run = runScenario(scenarios["client-approval"], stage, options);
    await assert.rejects(run, /No link/);
    assert.deepEqual(sent, ["POST", "PATCH"]);
  }));
