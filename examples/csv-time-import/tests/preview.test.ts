import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import {
  createClockifyEmulator,
  emulatorSettings,
} from "@apet97/clockify115-testkit/emulator";
import { storePreview } from "../src/lib/imports.js";
import { MAX_ROWS } from "../src/lib/rows.js";
import {
  csv,
  entriesNamed,
  HEADER,
  lab,
  MEMBER,
  OWNER,
  previewed,
  validRows,
  type Preview,
} from "./lab.js";

const PUBLIC_PROJECT = {
  id: "000000000000000000000a03",
  name: "Public Project",
};
const PUBLIC_TASK = { id: "000000000000000000000b03", name: "Public Task" };
const MOCK_TAG = { id: "000000000000000000000c01", name: "Mock Tag" };
const ZONED = { id: "0000000000000000000000c3", email: "zoned@example.com" };

function problems(preview: Preview) {
  return Object.fromEntries(
    preview.rows.map(({ row, outcome, problem }) => [
      row,
      outcome === "invalid" ? problem : outcome,
    ]),
  );
}

test("maps each row to users, projects, tasks and tags and stores one preview", async () => {
  await using run = await lab({ store: "sqlite" });
  await previewed(run, csv(validRows(3)));
  const preview = await previewed(run, csv(validRows(6)));
  assert.equal(preview.rows.length, 6);
  assert.ok(preview.rows.every(({ outcome }) => outcome === "pending"));
  assert.deepEqual(preview.rows.slice(0, 3), [
    {
      row: 2,
      outcome: "pending",
      user: { id: OWNER.id, name: "Mock User" },
      start: "2026-12-01T00:00:00Z",
      end: "2026-12-01T00:45:00Z",
      billable: false,
    },
    {
      row: 3,
      outcome: "pending",
      user: { id: MEMBER.id, name: MEMBER.name },
      project: PUBLIC_PROJECT,
      start: "2026-12-01T01:00:00Z",
      end: "2026-12-01T01:45:00Z",
      billable: false,
    },
    {
      row: 4,
      outcome: "pending",
      user: { id: MEMBER.id, name: MEMBER.name },
      project: PUBLIC_PROJECT,
      task: PUBLIC_TASK,
      tags: [MOCK_TAG],
      start: "2026-12-01T02:00:00Z",
      end: "2026-12-01T02:45:00Z",
      billable: false,
    },
  ]);
  const imports = await run.db.run(
    sql("SELECT import_id, status FROM csv_imports", []),
  );
  assert.deepEqual(
    imports.map((row) => ({ ...row })),
    [{ import_id: preview.importId, status: "previewed" }],
  );
});

test("a row without a billable value takes the setting of its project", async () => {
  const projects = ["Billed", "Internal"].map((name, index) => ({
    id: `0000000000000000000000d${index}`,
    name,
    billable: index === 0,
    public: true,
    archived: false,
  }));
  await using run = await lab({
    store: "sqlite",
    emulator: { seed: { projects } },
  });
  const row = (project: string, billable: string, hour: number) =>
    `mock@example.com,${project},,,Work,2026-12-02T0${hour}:00:00Z,,1:00,${billable}`;
  const { rows } = await previewed(
    run,
    csv([
      row("Billed", "", 1),
      row("Billed", "no", 2),
      row("Internal", "", 3),
      row("Internal", "yes", 4),
      row("", "", 5),
    ]),
  );
  const flags = [true, false, false, true, false];
  assert.deepEqual(
    rows.map((shown) => shown.outcome === "pending" && shown.billable),
    flags,
  );
  const stored = await run.db.run(
    sql("SELECT entry FROM csv_import_rows ORDER BY row_number"),
  );
  assert.deepEqual(
    stored.map(({ entry }) => JSON.parse(String(entry)).billable),
    flags,
  );
});

test("sends a tag once that a row names twice", async () => {
  await using run = await lab({ store: "sqlite" });
  const [, , row] = validRows(3);
  const twice = row!.replace("Mock Tag", '"Mock Tag, mock tag,Mock Tag"');
  assert.notEqual(twice, row);
  const [shown] = (await previewed(run, csv([twice]))).rows;
  assert.deepEqual(shown?.outcome === "pending" && shown.tags, [MOCK_TAG]);
  const [stored] = await run.db.run(sql("SELECT entry FROM csv_import_rows"));
  assert.deepEqual(JSON.parse(String(stored?.entry)).tagIds, [MOCK_TAG.id]);
});

test("binds at most 100 values in one statement, as D1 allows, and stores each row once", () => {
  const rows = Array.from({ length: MAX_ROWS }, (_, index) => ({
    row: index + 2,
    outcome: "invalid" as const,
    problem: "Give a user email or name.",
  }));
  const statements = storePreview(
    { workspaceId: "w", addonId: "a", importId: "i" },
    { createdAt: 0, previewedBy: "Ann" },
    rows,
  );
  assert.ok(statements.every(({ params }) => params.length <= 100));
  const numbers = statements
    .filter(({ sql }) => sql.includes("INTO csv_import_rows"))
    .flatMap(({ params }) =>
      params.filter((value) => typeof value === "number"),
    );
  assert.deepEqual(
    numbers,
    rows.map(({ row }) => row),
  );
});

test("names the problem of each row that cannot be imported", async () => {
  await using run = await lab({ store: "sqlite" });
  const preview = await previewed(
    run,
    csv([
      "nobody@example.com,,,,Unknown user,2026-12-02T09:00:00Z,,1:00,",
      "mock@example.com,Missing Project,,,Unknown project,2026-12-02T10:00:00Z,,1:00,",
      "mock@example.com,Public Project,Joined Task,,Wrong task,2026-12-02T11:00:00Z,,1:00,",
      "mock@example.com,,,Missing Tag,Unknown tag,2026-12-02T12:00:00Z,,1:00,",
      "mock@example.com,,Public Task,,No project,2026-12-02T13:00:00Z,,1:00,",
      "mock@example.com,,,,Bad start,2026-13-02 09:00,,1:00,",
      "mock@example.com,,,,End first,2026-12-02T15:00:00Z,2026-12-02T14:00:00Z,,",
      "mock@example.com,,,,Disagree,2026-12-02T16:00:00Z,2026-12-02T17:00:00Z,0:30,",
      "mock@example.com,,,,No end,2026-12-02T18:00:00Z,,,",
      "mock@example.com,,,,Bad duration,2026-12-02T18:00:00Z,,soon,",
      "mock@example.com,,,,Bad billable,2026-12-02T19:00:00Z,,1:00,maybe",
      "mock@example.com,,,,Twice,2026-12-02T20:00:00Z,,1:00,",
      "mock@example.com,,,,Twice,2026-12-02 20:00,2026-12-02 21:00,,",
      "mock@example.com,,,,Short row",
      "mock@example.com,,,,Twice,2026-12-02T20:00:00Z,,1:15,",
    ]),
  );
  assert.deepEqual(problems(preview), {
    2: "No user has this email or name.",
    3: "No active project has this name.",
    4: "The project has no active task with this name.",
    5: 'No tag has the name "Missing Tag".',
    6: "Give the project of the task.",
    7: "Write the start as YYYY-MM-DD HH:MM.",
    8: "The end must be after the start.",
    9: "The end and the duration do not agree.",
    10: "Give an end or a duration.",
    11: "Write the duration as H:MM or as hours, for example 1.5.",
    12: "Write billable as yes or no.",
    13: "pending",
    14: "This row repeats row 13.",
    15: "The row has 5 columns. The header has 9.",
    16: "This row is row 13 with another end. Keep one of them.",
  });
});

test("applies the fields that the workspace requires", async () => {
  await using run = await lab({
    store: "sqlite",
    emulator: {
      settings: {
        ...emulatorSettings(),
        forceProjects: true,
        forceDescription: true,
      },
    },
  });
  const preview = await previewed(
    run,
    csv([
      "mock@example.com,,,,No project,2026-12-03T09:00:00Z,,1:00,",
      "other@example.com,Public Project,,,,2026-12-03T10:00:00Z,,1:00,",
      "other@example.com,Public Project,,,Complete,2026-12-03T11:00:00Z,,1:00,",
    ]),
  );
  assert.deepEqual(problems(preview), {
    2: "The workspace requires a project.",
    3: "The workspace requires a description.",
    4: "pending",
  });
});

test("skips a row whose entry is already in Clockify", async () => {
  await using run = await lab({
    store: "sqlite",
    emulator: {
      // Clockify reads the bounds of an entry list in this zone.
      timeZone: "Asia/Tokyo",
      seed: {
        entries: [
          {
            id: "000000000000000000003001",
            userId: OWNER.id,
            description: "Already there",
            projectId: null,
            timeInterval: {
              start: "2026-12-04T09:00:00Z",
              end: "2026-12-04T10:00:00Z",
              duration: "PT1H",
            },
          },
          {
            id: "000000000000000000003002",
            userId: OWNER.id,
            description: null,
            projectId: null,
            timeInterval: {
              start: "2026-12-04T12:00:00Z",
              end: "2026-12-04T13:00:00Z",
              duration: "PT1H",
            },
          },
          {
            id: "000000000000000000003003",
            userId: OWNER.id,
            description: "Still running",
            projectId: null,
            timeInterval: { start: "2026-12-04T11:00:00Z", end: null },
          },
          // The entry of row 3, but of the other member.
          {
            id: "000000000000000000003005",
            userId: MEMBER.id,
            description: "Not there",
            projectId: null,
            timeInterval: {
              start: "2026-12-04T10:00:00Z",
              end: "2026-12-04T11:00:00Z",
              duration: "PT1H",
            },
          },
          // It starts as the span of the file's rows ends.
          {
            id: "000000000000000000003004",
            userId: OWNER.id,
            description: "Later",
            projectId: null,
            timeInterval: {
              start: "2026-12-04T12:00:01Z",
              end: "2026-12-04T13:00:00Z",
              duration: "PT59M59S",
            },
          },
        ],
      },
    },
  });
  const preview = await previewed(
    run,
    csv([
      "mock@example.com,,,,Already there,2026-12-04T09:00:00Z,2026-12-04T10:00:00Z,,",
      "mock@example.com,,,,Not there,2026-12-04T10:00:00Z,2026-12-04T11:00:00Z,,",
      "mock@example.com,,,,,2026-12-04T12:00:00Z,2026-12-04T13:00:00Z,,",
      "mock@example.com,,,,Other,2026-12-04T12:00:00Z,2026-12-04T13:00:00Z,,",
      "mock@example.com,,,,Still running,2026-12-04T11:00:00Z,2026-12-04T12:00:00Z,,",
    ]),
  );
  assert.deepEqual(problems(preview), {
    2: "exists",
    3: "pending",
    4: "exists",
    5: "pending",
    6: "pending",
  });
});

test("does not add a corrected row beside the entry with its old end", async () => {
  await using run = await lab({ store: "sqlite" });
  const row = (duration: string, text = "Call") =>
    `mock@example.com,,,,${text},2026-12-01 09:00,,${duration},`;
  await previewed(run, csv([row("0:40")]));
  const first = await run.action("/actions/start");
  assert.equal(await run.settled(first.importId!), "completed");
  const preview = await previewed(
    run,
    csv([row("0:45"), row("0:45", "Another call")]),
  );
  assert.deepEqual(problems(preview), {
    2: "Clockify has this entry with another end: 2026-12-01T09:40:00Z. Correct the entry in Clockify, because the import does not change it.",
    3: "pending",
  });
  assert.match(preview.message, /^1 rows can be imported, 1 rows are not/);
  assert.equal((await run.action("/actions/start")).status, "started");
  assert.equal(await run.settled(preview.importId), "completed");
  const [call, another] = entriesNamed(run.clock, "Call");
  assert.partialDeepStrictEqual(call, {
    timeInterval: { end: "2026-12-01T09:40:00Z" },
  });
  assert.equal(another, undefined);
});

test("offers no start for a file in which no row can be imported", async () => {
  await using run = await lab({ store: "sqlite" });
  const wrong = "nobody@example.com,,,,Work,2026-12-02T09:00:00Z,,1:00,";
  const preview = await previewed(run, csv([wrong]));
  assert.equal(
    preview.message,
    "0 rows can be imported, 1 rows are not valid and 0 rows are already in Clockify. There is nothing to import: each row is already in Clockify or not valid. For a row that is not valid, the column Problem says why.",
  );
  const page = await run.page();
  assert.match(page, /There is nothing to import:/);
  assert.doesNotMatch(page, /Press Start to import|action="\/actions\/start"/);

  await previewed(run, csv(validRows(1)));
  assert.match(
    await run.page(),
    /Press Start to import.*action="\/actions\/start"/s,
  );
});

test("reads a time without an offset in the time zone of the user", async () => {
  const users = createClockifyEmulator().state.users.map((user) => ({
    ...user,
    id: String(user.id),
  }));
  const zoned = {
    ...users[1],
    ...ZONED,
    name: "Zoned User",
    settings: { timeZone: "Europe/Belgrade", weekStart: "MONDAY" },
  };
  await using run = await lab({
    store: "sqlite",
    emulator: { seed: { users: [...users, zoned] } },
  });
  const preview = await previewed(
    run,
    csv([
      `${ZONED.email},,,,Winter,2026-12-05 09:00,,1:30,`,
      `${ZONED.email},,,,Gap,2026-03-29 02:30,,1:00,`,
      `${ZONED.email},,,,Offset,2026-12-05T12:00:00+05:00,,1:00,`,
    ]),
  );
  assert.deepEqual(
    preview.rows.map(({ row, start, end, problem }) => ({
      row,
      start,
      end,
      problem,
    })),
    [
      {
        row: 2,
        start: "2026-12-05T08:00:00Z",
        end: "2026-12-05T09:30:00Z",
        problem: undefined,
      },
      {
        row: 3,
        start: undefined,
        end: undefined,
        problem: "This time does not exist in the time zone of the user.",
      },
      {
        row: 4,
        start: "2026-12-05T07:00:00Z",
        end: "2026-12-05T08:00:00Z",
        problem: undefined,
      },
    ],
  );
});

test("shows the wait that Clockify asks for when 429s outlast the page retries, and stores nothing", async () => {
  await using run = await lab({ store: "sqlite" });
  run.clock.inject({
    kind: "clockify-429",
    retryAfter: 1,
    operation: "users.list",
    // A page read is sent again at most twice after a 429, so the third 429 reaches the person.
    remaining: 3,
  });
  assert.deepEqual(await run.preview(csv(validRows(1))), {
    code: 200,
    body: {
      status: "failed",
      message: "Clockify received too many requests. Try again in 1 s.",
    },
  });
  assert.deepEqual(
    await run.db.run(sql("SELECT import_id FROM csv_imports", [])),
    [],
  );
});

test("says that Clockify refused, not that it did not answer, and stores nothing", async () => {
  await using run = await lab({
    store: "sqlite",
    // The recorded answer to a member who asks for the tasks of a private project without being in it.
    transport: (clock) => async (input, init) => {
      const request = new Request(input, init);
      return new URL(request.url).pathname.endsWith("/tasks")
        ? Response.json(
            { message: "Access Denied", code: 501 },
            { status: 403 },
          )
        : clock.fetch(request);
    },
  });
  const row = `${OWNER.email},Joined Project,Joined Task,,Meeting,2026-12-02 09:00,,1:00,`;
  assert.deepEqual((await run.preview(csv([row]))).body, {
    status: "failed",
    message: "Clockify did not let the add-on read or change these records.",
  });
  assert.deepEqual(
    await run.db.run(sql("SELECT import_id FROM csv_imports", [])),
    [],
  );
});

test("refuses a file that it cannot read, and stores nothing", async () => {
  await using run = await lab({ store: "sqlite" });
  const [row] = validRows(1);
  assert.ok(row);
  const tooMany = Array.from({ length: MAX_ROWS + 1 }, () => row);
  const refusals = {
    "": "Choose a file that has text.",
    [HEADER + "\n"]: "The file has no rows.",
    "user,start,end,note\nmock@example.com,2026-12-06 09:00,2026-12-06 10:00,x\n":
      'The column "note" is not known. Use these columns: user, project, task, tags, description, start, end, duration, billable.',
    "project,start,end\nPublic Project,2026-12-06 09:00,2026-12-06 10:00\n":
      'Add the column "user".',
    "user,start\nmock@example.com,2026-12-06 09:00\n":
      'Add the column "end" or the column "duration".',
    'user,start,end,description\nmock@example.com,2026-12-06 09:00,2026-12-06 10:00,"open\n':
      "Row 2 has a quote that does not close.",
    [csv(tooMany)]:
      `The file has more than ${MAX_ROWS} rows. Split it into smaller files.`,
  };
  for (const [text, message] of Object.entries(refusals))
    assert.deepEqual(await run.preview(text), {
      code: 400,
      body: { errors: { csv: message } },
    });
  assert.deepEqual(
    await run.db.run(sql("SELECT import_id FROM csv_imports", [])),
    [],
  );
});

test("a row that Clockify answers with an error for a required custom field shows that error", async () => {
  await using run = await lab({
    store: "sqlite",
    emulator: { scenarios: ["required-custom-fields"] },
  });
  const start = "2026-12-01T09:00:00Z,,1:00,";
  const preview = await previewed(
    run,
    csv([`${OWNER.email},,,,Work,${start}`]),
  );
  assert.equal((await run.action("/actions/start")).status, "started");
  assert.equal(await run.settled(preview.importId), "failed");
  const page = await run.page();
  assert.match(page, /1 unknown/);
  assert.match(
    page,
    /Clockify answered with an error \(HTTP 400\)\. A required custom field can be the reason/,
  );
});
