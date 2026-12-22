import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { MAX_PROJECTS } from "../src/lib/settings.js";
import type { Summary } from "../src/lib/summary.js";
import { lab, PROJECTS, secretOf, stores, TOKYO } from "./lab.js";

const TWIN = {
  id: "000000000000000000000a04",
  name: "Public Project",
  color: "#03A9F4",
  billable: false,
  public: true,
  archived: false,
  memberships: [],
};

for (const store of stores) {
  test(`${store}: refuses settings that the add-on cannot use, with one message for each field`, async () => {
    await using run = await lab({ store });
    for (const [body, errors] of [
      [
        {
          ...TOKYO,
          destination: "http://example.com/reports",
          hour: 24,
          timeZone: "Mars/Olympus",
        },
        ["destination", "hour", "timeZone"],
      ],
      [{ ...TOKYO, destination: "https://127.0.0.1/reports" }, ["destination"]],
      [{ ...TOKYO, destination: "", hour: 9.5 }, ["hour"]],
      [{ ...TOKYO, destination: "", day: "Someday" }, ["day"]],
      [
        {
          ...TOKYO,
          destination: "",
          projects: Array.from(
            { length: MAX_PROJECTS + 1 },
            (_, index) => `Project ${index}`,
          ).join("\n"),
        },
        ["projects"],
      ],
    ] as const) {
      const reply = await run.save(body);
      assert.equal(reply.code, 400, JSON.stringify(body));
      assert.deepEqual(
        Object.keys((reply.body as { errors: object }).errors).sort(),
        errors,
      );
    }
    assert.deepEqual(
      await run.save({
        ...TOKYO,
        destination: "",
        projects: "No Such Project",
      }),
      {
        code: 400,
        body: {
          errors: {
            projects:
              "No Such Project is not the name of an active project or the ID of a project.",
          },
        },
      },
    );
    assert.deepEqual(await run.weeks(), []);
    assert.match(await run.page(), /Open the settings of the add-on/);
  });

  test(`${store}: takes the first and the last hour of the day and refuses the ones outside it`, async () => {
    await using run = await lab({ store });
    for (const [hour, code] of [
      [-1, 400],
      [0, 200],
      [23, 200],
      [24, 400],
    ])
      assert.equal(
        (await run.save({ ...TOKYO, destination: "", hour })).code,
        code,
        `Hour ${hour}`,
      );
  });

  test(`${store}: shows the wait that Clockify asks for when 429s outlast the page retries, and saves nothing`, async () => {
    await using run = await lab({ store });
    run.clock.inject({
      kind: "clockify-429",
      retryAfter: 1,
      operation: "projects.list",
      // A page read is sent again at most twice after a 429, so the third 429 reaches the person.
      remaining: 3,
    });
    assert.deepEqual(
      await run.save({ ...TOKYO, destination: "", projects: "Joined Project" }),
      {
        code: 400,
        body: {
          errors: {
            projects: "Clockify received too many requests. Try again in 1 s.",
          },
        },
      },
    );
    assert.match(await run.page("/settings"), /Save the settings to start\./);
  });

  test(`${store}: past the 10,000 projects it reads, names an unsearched project and still saves the others`, async () => {
    // Clockify lists projects by name, so these names sort like their numbers.
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...TWIN,
        id: (0xb0000 + index).toString(16).padStart(24, "0"),
        name: `Project ${String(index).padStart(5, "0")}`,
      }));
    await using run = await lab({ store, projects: many(10_001) });
    assert.deepEqual(
      await run.save({ ...TOKYO, destination: "", projects: "Project 10000" }),
      {
        code: 400,
        body: {
          errors: {
            projects:
              "Project 10000 is not among the first 10,000 projects that the add-on reads.",
          },
        },
      },
    );
    // One read of 10,000 projects uses 51 of the 50 requests per second an add-on may send.
    await run.clock.advance(1_000);
    assert.deepEqual(
      (
        await run.save({
          ...TOKYO,
          destination: "",
          projects: "Project 00000",
        })
      ).body,
      {
        errors: {
          projects:
            "The workspace has more than 10,000 projects, so another may also be named Project 00000. Enter the project ID, for example 0000000000000000000b0000 for the one the add-on found.",
        },
      },
    );
    await run.clock.advance(1_000);
    const saved = await run.save({
      ...TOKYO,
      destination: "",
      projects: many(1)[0]!.id,
    });
    assert.deepEqual(saved, {
      code: 200,
      body: {
        message: "The settings are saved. Each report includes 1 projects.",
      },
    });
    const UNKNOWN = "ffffffffffffffffffffffff";
    // An ID past the 10,000th project is read directly. Each request takes 25 ms here, as a
    // real read does, so the list and the direct read stay inside the add-on rate limit.
    const past = many(10_002);
    await using slow = await lab({
      store,
      projects: [...past.slice(0, -1), { ...past.at(-1)!, archived: true }],
      transport: (clock) => async (input, init) => {
        await clock.advance(25);
        return clock.fetch(input, init);
      },
    });
    const direct = await slow.save({
      ...TOKYO,
      destination: "",
      projects: past.at(-2)!.id,
    });
    assert.deepEqual(direct, {
      code: 200,
      body: {
        message: "The settings are saved. Each report includes 1 projects.",
      },
    });
    // An archived project's ID counts, as it does inside the list.
    await slow.clock.advance(1_000);
    assert.equal(
      (
        await slow.save({
          ...TOKYO,
          destination: "",
          projects: past.at(-1)!.id,
        })
      ).code,
      200,
    );
    await slow.clock.advance(1_000);
    // Clockify answers 400 "doesn't belong to Workspace" for an unknown ID.
    assert.deepEqual(
      (
        await slow.save({
          ...TOKYO,
          destination: "",
          projects: UNKNOWN,
        })
      ).body,
      {
        errors: {
          projects: `${UNKNOWN} is not the ID of a project.`,
        },
      },
    );
    await using archived = await lab({
      store,
      projects: [
        {
          ...TWIN,
          id: "0000000000000000000c0000",
          name: "Old Project",
          archived: true,
        },
        ...many(10_000),
      ],
    });
    assert.deepEqual(
      (
        await archived.save({
          ...TOKYO,
          destination: "",
          projects: "Old Project",
        })
      ).body,
      {
        errors: {
          projects:
            "Old Project is not the name of an active project or the ID of a project.",
        },
      },
    );
  });

  test(`${store}: saves the settings, keeps the secret and reports only the chosen projects`, async () => {
    await using run = await lab({ store, projects: [TWIN] });
    const blank = await run.page("/settings", "Asia/Tokyo");
    assert.match(blank, /<input[^>]* name="timeZone"[^>]* value="Asia\/Tokyo"/);
    // The token of a workspace owner names no zone. The profile then does.
    const { users } = run.clock.state as unknown as {
      users: { settings: { timeZone: string } }[];
    };
    for (const user of users) user.settings.timeZone = "Pacific/Auckland";
    assert.match(
      await run.page("/settings"),
      /<input[^>]* name="timeZone"[^>]* value="Pacific\/Auckland"/,
    );
    assert.match(blank, /Save the settings to start\./);
    assert.doesNotMatch(blank, /name="secret"/);
    assert.deepEqual(
      await run.save({ ...TOKYO, destination: "", projects: "Public Project" }),
      {
        code: 400,
        body: {
          errors: {
            projects:
              "2 projects have the name Public Project. Enter the project ID.",
          },
        },
      },
    );
    assert.deepEqual(
      await run.save({
        ...TOKYO,
        destination: "",
        projects: `Joined Project\n${PROJECTS.public}\n\nJoined Project`,
      }),
      {
        code: 200,
        body: {
          message: "The settings are saved. Each report includes 2 projects.",
        },
      },
    );
    const saved = await run.page("/settings");
    const secret = secretOf(saved);
    assert.match(saved, /data-copy="save-secret"/);
    assert.match(
      saved,
      /<textarea[^>]* name="projects"[^>]*>\nJoined Project\nPublic Project<\/textarea>/,
    );
    assert.equal(
      (
        await run.save({
          ...TOKYO,
          hour: 8,
          destination: "",
          projects: "Joined Project\nPublic Project",
          secret: "chosen by the browser",
        })
      ).code,
      200,
    );
    const again = await run.page("/settings");
    assert.equal(secretOf(again), secret);
    assert.ok(
      !JSON.stringify([
        await run.db.run(sql("SELECT * FROM report_settings")),
        await run.db.run(sql("SELECT * FROM clockify_addon_data")),
      ]).includes(secret),
      "The database holds the secret only encrypted.",
    );
    assert.match(again, /<input[^>]* name="hour"[^>]* value="8"/);
    await run.run();
    const week = (await run.weeks()).at(0);
    assert.ok(week);
    const summary = JSON.parse(String(week.summary)) as Summary;
    assert.deepEqual(summary.totals, {
      seconds: 21_600,
      billableSeconds: 18_000,
      billableAmount: {
        kind: "known",
        byCurrency: [{ currency: "USD", minor: 35_000 }],
      },
    });
    assert.deepEqual(
      summary.projects.map(({ subject }) => subject),
      [
        { kind: "named", id: PROJECTS.joined, name: "Joined Project" },
        { kind: "named", id: PROJECTS.public, name: "Public Project" },
      ],
    );
  });
}
