// Release 1 of this add-on is installed in workspaces. These tests start on its tables, which migration 1 makes, with
// the rows that it stored, so they fail when a change of the tables forgets the installations that exist.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql, type SqlStatement } from "@apet97/clockify-addon-sdk/stores/sql";
import type { Summary } from "../src/lib/summary.js";
import { weekFrom } from "../src/lib/weeks.js";
import {
  assertSigned,
  HOUR_MS,
  lab,
  secretOf,
  stores,
  TOKYO,
  type Lab,
} from "./lab.js";

/** What release 1 made at the first save: 32 random bytes. */
const SECRET = "3q2-7wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const STOPPED =
  "The receiver answered HTTP 500. The add-on stopped after 3 sends.";
/** One stored week in each state of release 1: its delivery, the sends that it counted and the problem. */
const READY = [
  ["2026-11-01", "none", 0, null],
  ["2026-11-08", "delivered", 1, null],
  ["2026-11-15", "failed", 3, STOPPED],
  ["2026-11-22", "pending", 1, "The receiver answered HTTP 503."],
  ["2026-11-29", "pending", 0, null],
] as const;
const reportId = (day: string) =>
  `00000000-0000-4000-8000-0000${day.replaceAll("-", "")}`;

function summary(workspaceId: string, firstDay: string): Summary {
  return {
    workspaceId,
    week: { ...weekFrom(firstDay, TOKYO.timeZone), weekStart: "SUNDAY" },
    entries: 1,
    totals: {
      seconds: 3600,
      billableSeconds: 3600,
      billableAmount: {
        kind: "known",
        byCurrency: [{ currency: "USD", minor: 5000 }],
      },
    },
    projects: [],
    users: [],
  };
}

function stored(site: {
  readonly workspaceId: string;
  readonly addonId: string;
  readonly destination: string;
}): SqlStatement[] {
  const owner = [site.workspaceId, site.addonId];
  const report = (
    firstDay: string,
    status: string,
    values: readonly (string | number | null)[],
  ) =>
    sql(
      "INSERT INTO weekly_reports (workspace_id, addon_id, first_day, time_zone, report_id, status, attempts, summary, refusal, problem, delivery, sends, delivery_problem) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        ...owner,
        firstDay,
        TOKYO.timeZone,
        reportId(firstDay),
        status,
        ...values,
      ],
    );
  return [
    sql(
      "INSERT INTO report_settings (workspace_id, addon_id, destination, secret, send_day, send_hour, time_zone, projects) VALUES (?, ?, ?, ?, 'MONDAY', 9, ?, '[]')",
      [...owner, site.destination, SECRET, TOKYO.timeZone],
    ),
    report("2026-10-18", "failed", [
      2,
      null,
      null,
      "Clockify did not answer.",
      "none",
      0,
      null,
    ]),
    report("2026-10-25", "forbidden", [1, null, "plan", null, "none", 0, null]),
    ...READY.map(([firstDay, ...delivery]) =>
      report(firstDay, "ready", [
        1,
        JSON.stringify(summary(site.workspaceId, firstDay)),
        null,
        null,
        ...delivery,
      ]),
    ),
  ];
}

const deliveries = async (run: Lab) =>
  (await run.weeks()).map((row) => [
    row.first_day,
    row.delivery,
    Number(row.sends),
    row.delivery_problem,
  ]);

/** Whether the tables hold this text where a person who reads the database sees it. */
async function readable(run: Lab, text: string): Promise<boolean> {
  const rows = await Promise.all(
    ["report_settings", "clockify_addon_data"].map((table) =>
      run.db.run(sql(`SELECT * FROM ${table}`)),
    ),
  );
  return JSON.stringify(rows).includes(text);
}

/** The first day of each week that the receiver got. Each report has the signature of the secret of release 1. */
const received = (run: Lab) =>
  run.receiver.calls.map((call) => {
    assertSigned(call, SECRET);
    return (JSON.parse(call.body) as Summary).week.firstDay;
  });

const OLDER = [
  ["2026-10-18", "none", 0, null],
  ["2026-10-25", "none", 0, null],
] as const;

for (const store of stores) {
  test(`${store}: an installation of release 1 keeps its settings, its secret and its reports`, async () => {
    await using run = await lab({ store, stored });
    assert.deepEqual(await deliveries(run), [...OLDER, ...READY]);
    run.receiver.answerNext(503, 404);
    await run.run();
    assert.deepEqual(received(run), ["2026-11-22", "2026-11-29", "2026-12-06"]);
    assert.ok(!(await readable(run, SECRET)), "No table shows the secret.");
    const states = async () =>
      (await deliveries(run)).slice(5).map(([, state]) => state);
    assert.deepEqual(await states(), ["pending", "pending", "delivered"]);
    const page = await run.page();
    for (const text of [
      "Not sent: no webhook URL",
      `Not delivered. ${STOPPED}`,
      "HTTP 503. The add-on sends again in one hour.",
      "Clockify refused the report: the plan of the workspace does not include it.",
      "$50.00",
    ])
      assert.ok(page.includes(text), `The page shows: ${text}`);

    run.receiver.answerNext(503, 404, 503, 404);
    for (let hour = 0; hour < 2; hour++) {
      await run.clock.advance(HOUR_MS);
      await run.run();
    }
    assert.deepEqual(
      await states(),
      ["blocked", "blocked", "delivered"],
      "The tables hold a state that release 1 did not have.",
    );
    const settings = { ...TOKYO, destination: run.receiver.url };
    assert.equal((await run.save(settings)).code, 200);
    assert.equal(secretOf(await run.page("/settings")), SECRET);
    await run.clock.advance(HOUR_MS);
    await run.run();
    assert.deepEqual(received(run).slice(7), ["2026-11-22", "2026-11-29"]);
    assert.deepEqual((await deliveries(run)).slice(0, 5), [
      ...OLDER,
      ...READY.slice(0, 3),
    ]);
  });

  for (const [first, use] of Object.entries({
    save: async (run: Lab) => {
      const settings = { ...TOKYO, destination: run.receiver.url };
      assert.equal((await run.save(settings)).code, 200);
    },
    view: (run: Lab) => run.page("/settings"),
  }))
    test(`${store}: the first ${first} of the settings after the update keeps the secret of release 1`, async () => {
      await using run = await lab({ store, stored });
      await use(run);
      assert.ok(!(await readable(run, SECRET)), "No table shows the secret.");
      assert.equal(secretOf(await run.page("/settings")), SECRET);
    });

  test(`${store}: a move of the secret that was cut off ends at the next run`, async () => {
    await using run = await lab({ store, stored });
    await run.page("/settings");
    // The database after a process that saved the secret and stopped before it emptied the old column.
    await run.db.run(
      sql("UPDATE report_settings SET old_secret = ?", [SECRET]),
    );
    await run.run();
    assert.ok(!(await readable(run, SECRET)), "No table shows the secret.");
    assert.equal(secretOf(await run.page("/settings")), SECRET);
  });
}
