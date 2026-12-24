import assert from "node:assert/strict";
import { test } from "node:test";
import type { Line, Summary } from "../src/lib/summary.js";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { MAX_SENDS } from "../src/lib/delivery.js";
import {
  assertSigned,
  entry,
  HOUR_MS,
  isReport,
  lab,
  OWNER,
  PROJECTS,
  refusing,
  firstReport,
  secretOf,
  stores,
  TOKYO,
  weekEntries,
  type Lab,
} from "./lab.js";

const WEEK_MS = 7 * 24 * HOUR_MS;

type Sent = Summary & { readonly reportId: string };

function lines(items: readonly Line[]) {
  return items.map((line) => [
    line.subject.kind === "named"
      ? line.subject.name
      : line.subject.kind === "unnamed"
        ? line.subject.id
        : "none",
    line.seconds,
    line.billableSeconds,
    line.billableAmount.kind === "known"
      ? line.billableAmount.byCurrency.map(
          ({ currency, minor }) => `${minor} ${currency}`,
        )
      : line.billableAmount.kind,
  ]);
}

async function deliveries(run: Lab) {
  return (await run.weeks()).map((row) => [
    row.first_day,
    row.status,
    row.delivery,
    Number(row.sends),
    row.delivery_problem,
  ]);
}

async function nextHour(run: Lab) {
  await run.clock.advance(HOUR_MS);
  return run.run();
}

const amountShown = async (request: Request) =>
  isReport(request) &&
  ((await request.json()) as { amountShown?: string }).amountShown ===
    undefined;

for (const store of stores) {
  test(`${store}: builds the report of the last full week once and sends it signed`, async () => {
    await using run = await lab({ store });
    const saved = await run.save({ ...TOKYO, destination: run.receiver.url });
    assert.equal(saved.code, 200, JSON.stringify(saved.body));
    const secret = secretOf(await run.page("/settings"));
    assert.deepEqual(await run.run(), [
      {
        status: "succeeded",
        result: {
          status: "done",
          built: { status: "ready", week: "2026-12-06" },
          sent: ["delivered"],
        },
      },
    ]);
    const [received, ...more] = run.receiver.calls;
    assert.ok(received);
    assert.equal(more.length, 0);
    assertSigned(received, secret);
    const report = JSON.parse(received.body) as Sent;
    assert.equal(report.workspaceId, run.clock.workspaceId);
    assert.deepEqual(report.week, {
      firstDay: "2026-12-06",
      lastDay: "2026-12-12",
      timeZone: "Asia/Tokyo",
      start: "2026-12-05T15:00:00.000Z",
      end: "2026-12-12T15:00:00.000Z",
      weekStart: "SUNDAY",
    });
    assert.equal(report.entries, 5);
    assert.deepEqual(report.totals, {
      seconds: 25_200,
      billableSeconds: 19_800,
      billableAmount: {
        kind: "known",
        byCurrency: [{ currency: "USD", minor: 36_000 }],
      },
    });
    assert.deepEqual(lines(report.projects), [
      ["Joined Project", 18_000, 18_000, ["35000 USD"]],
      ["Public Project", 3_600, 0, ["0 USD"]],
      ["none", 1_800, 0, ["0 USD"]],
      ["Hidden Project", 1_800, 1_800, ["1000 USD"]],
    ]);
    assert.deepEqual(lines(report.users), [
      ["Mock User", 12_600, 9_000, ["21000 USD"]],
      ["Other User", 12_600, 10_800, ["15000 USD"]],
    ]);
    const page = await run.page();
    assert.match(page, /2026-12-06 to 2026-12-12 \(Asia\/Tokyo\)/);
    assert.match(page, /Delivered/);
    // 25,200 s in total and 19,800 s billable, as in the report above; the first project line is 5 h of each.
    assert.match(page, /<td>7\.00 h<\/td><td>5\.50 h<\/td><td>\$360\.00/);
    assert.match(
      page,
      /Joined Project<\/th><td>5\.00 h<\/td><td>5\.00 h<\/td>/,
    );
    assert.match(page, /Without project/);
    assert.match(page, /Other User/);
    await run.clock.advance(HOUR_MS);
    assert.deepEqual(await run.run(), [
      {
        status: "succeeded",
        result: {
          status: "done",
          built: { status: "current", week: "2026-12-06" },
          sent: [],
        },
      },
    ]);
    assert.equal(run.receiver.calls.length, 1);
    assert.deepEqual(
      (await run.weeks()).map((row) => [
        row.first_day,
        row.status,
        row.delivery,
        Number(row.sends),
      ]),
      [["2026-12-06", "ready", "delivered", 1]],
    );
  });

  test(`${store}: after a stop of three weeks it builds only the newest week`, async () => {
    await using run = await lab({
      store,
      entries: [
        ...weekEntries(),
        entry({
          userId: OWNER,
          projectId: PROJECTS.joined,
          start: "2026-12-28T00:00:00Z",
          end: "2026-12-28T01:00:00Z",
          rate: 10_000,
        }),
      ],
    });
    assert.equal(
      (await run.save({ ...TOKYO, destination: run.receiver.url })).code,
      200,
    );
    await run.clock.advance(3 * WEEK_MS);
    assert.deepEqual(await run.run(), [
      {
        status: "succeeded",
        result: {
          status: "done",
          built: { status: "ready", week: "2026-12-27" },
          sent: ["delivered"],
        },
      },
    ]);
    await nextHour(run);
    assert.deepEqual(await deliveries(run), [
      ["2026-12-27", "ready", "delivered", 1, null],
    ]);
    assert.equal(run.receiver.calls.length, 1);
    const report = JSON.parse(run.receiver.calls.at(0)?.body ?? "") as Sent;
    assert.equal(report.week.firstDay, "2026-12-27");
    assert.equal(report.entries, 1);
  });

  test(`${store}: two processes on one store build and send one report`, async () => {
    await using run = await lab({ store });
    await run.boot();
    assert.equal(
      (await run.save({ ...TOKYO, destination: run.receiver.url })).code,
      200,
    );
    for (let hour = 0; hour < 3; hour++) {
      const runs = await run.run();
      assert.deepEqual(
        runs.map(({ status }) => status).sort(),
        ["skipped", "succeeded"],
        JSON.stringify(runs),
      );
      await run.clock.advance(HOUR_MS);
    }
    assert.deepEqual(await deliveries(run), [
      ["2026-12-06", "ready", "delivered", 1, null],
    ]);
    assert.equal(run.receiver.calls.length, 1);
  });

  test(`${store}: sends again in the next hour after a 5xx answer or a lost connection`, async () => {
    await using run = await lab({ store });
    run.receiver.answerNext(503, "drop", 200);
    assert.equal(
      (await run.save({ ...TOKYO, destination: run.receiver.url })).code,
      200,
    );
    await run.run();
    assert.deepEqual(await deliveries(run), [
      ["2026-12-06", "ready", "pending", 1, "The receiver answered HTTP 503."],
    ]);
    assert.match(
      await run.page(),
      /The receiver answered HTTP 503\. The add-on sends again in one hour\./,
    );
    await nextHour(run);
    assert.deepEqual(await deliveries(run), [
      ["2026-12-06", "ready", "pending", 2, "The receiver did not answer."],
    ]);
    await nextHour(run);
    await nextHour(run);
    assert.deepEqual(await deliveries(run), [
      ["2026-12-06", "ready", "delivered", 3, null],
    ]);
    const ids = run.receiver.calls.map(({ headers }) =>
      headers.get("x-weekly-report-id"),
    );
    assert.equal(ids.length, 3);
    assert.equal(new Set(ids).size, 1);
    assert.match(await run.page(), /Delivered after 3 sends/);
  });

  test(`${store}: stops after ${MAX_SENDS} sends, and sends again when an admin saves the settings`, async () => {
    await using run = await lab({ store });
    run.receiver.answerNext(...Array<number>(MAX_SENDS).fill(500));
    assert.equal(
      (await run.save({ ...TOKYO, destination: run.receiver.url })).code,
      200,
    );
    await run.run();
    for (let hour = 0; hour < MAX_SENDS + 1; hour++) await nextHour(run);
    assert.equal(run.receiver.calls.length, MAX_SENDS);
    assert.deepEqual(await deliveries(run), [
      [
        "2026-12-06",
        "ready",
        "blocked",
        MAX_SENDS,
        `The receiver answered HTTP 500. The add-on stopped after ${MAX_SENDS} sends.`,
      ],
    ]);
    assert.equal(
      (await run.save({ ...TOKYO, destination: run.receiver.url })).code,
      200,
    );
    await nextHour(run);
    assert.deepEqual(await deliveries(run), [
      ["2026-12-06", "ready", "delivered", 1, null],
    ]);
    assert.equal(run.receiver.calls.length, MAX_SENDS + 1);
    assert.equal(new Set(run.receiver.calls.map(({ body }) => body)).size, 1);
  });

  test(`${store}: a URL that answers 410 gets the report again, and the corrected URL gets the same text at once`, async () => {
    await using run = await lab({ store });
    run.receiver.answer = ({ path }) => (path === "/reports" ? 410 : 200);
    assert.equal(
      (await run.save({ ...TOKYO, destination: run.receiver.url })).code,
      200,
    );
    await run.run();
    assert.match(
      await run.page(),
      /The receiver answered HTTP 410\. The add-on sends again in one hour\./,
    );
    for (let hour = 0; hour < MAX_SENDS; hour++) await nextHour(run);
    assert.equal(run.receiver.calls.length, MAX_SENDS);
    assert.deepEqual(await deliveries(run), [
      [
        "2026-12-06",
        "ready",
        "blocked",
        MAX_SENDS,
        `The receiver answered HTTP 410. The add-on stopped after ${MAX_SENDS} sends.`,
      ],
    ]);
    assert.match(
      await run.page(),
      /Not delivered\. The receiver answered HTTP 410\. .* Correct the webhook URL/,
    );
    const destination = run.receiver.origin + "/moved";
    assert.equal((await run.save({ ...TOKYO, destination })).code, 200);
    await nextHour(run);
    assert.deepEqual(await deliveries(run), [
      ["2026-12-06", "ready", "delivered", 1, null],
    ]);
    assert.deepEqual(
      run.receiver.calls.map(({ path }) => path),
      [...Array<string>(MAX_SENDS).fill("/reports"), "/moved"],
    );
    assert.equal(new Set(run.receiver.calls.map(({ body }) => body)).size, 1);
  });

  test(`${store}: saving the same settings again sends a report that the URL refused`, async () => {
    await using run = await lab({ store });
    run.receiver.answer = () => 404;
    const settings = { ...TOKYO, destination: run.receiver.url };
    assert.equal((await run.save(settings)).code, 200);
    await run.run();
    for (let hour = 0; hour < MAX_SENDS; hour++) await nextHour(run);
    run.receiver.answer = () => 200;
    await nextHour(run);
    assert.equal(run.receiver.calls.length, MAX_SENDS);
    assert.equal((await run.save(settings)).code, 200);
    await nextHour(run);
    await nextHour(run);
    assert.equal(run.receiver.calls.length, MAX_SENDS + 1);
    assert.deepEqual(await deliveries(run), [
      ["2026-12-06", "ready", "delivered", 1, null],
    ]);
  });

  test(`${store}: each report goes to the URL that is saved when it is sent, and one that cannot go stops no other`, async () => {
    await using run = await lab({ store });
    assert.equal(
      (await run.save({ ...TOKYO, destination: run.receiver.url })).code,
      200,
    );
    run.receiver.answer = () => 404;
    await run.run();
    // The twin has an entry without rates in the next week, and no report of it then.
    run.clock.state.entries.length = 0;
    await run.clock.advance(WEEK_MS);
    await run.run();
    // Two reports wait, and the next run builds the third one. The first one has no usable ID.
    await run.db.run(
      sql(
        "UPDATE weekly_reports SET report_id = 'not an ID' WHERE first_day = '2026-12-06'",
      ),
    );
    const destination = run.receiver.origin + "/moved";
    run.receiver.answer = async ({ path }) => {
      if (path === "/reports")
        assert.equal((await run.save({ ...TOKYO, destination })).code, 200);
      return 200;
    };
    await run.clock.advance(WEEK_MS);
    assert.deepEqual(
      (await run.run()).map(({ status }) => status),
      ["failed"],
    );
    assert.deepEqual(await deliveries(run), [
      ["2026-12-06", "ready", "pending", 2, "The receiver answered HTTP 404."],
      ["2026-12-13", "ready", "delivered", 2, null],
      ["2026-12-20", "ready", "delivered", 1, null],
    ]);
    assert.deepEqual(
      run.receiver.calls.map(({ path }) => path),
      ["/reports", "/reports", "/reports", "/reports", "/moved"],
    );
  });

  test(`${store}: waits as long as the receiver asks, also in a new process`, async () => {
    await using run = await lab({ store });
    run.receiver.answerNext({ status: 429, retryAfter: 7200 }, "broken-body");
    assert.equal(
      (await run.save({ ...TOKYO, destination: run.receiver.url })).code,
      200,
    );
    await run.run();
    assert.match(
      await run.page(),
      /HTTP 429\. The add-on sends again after 2026-12-14T03:00 UTC\./,
    );
    await run.boot();
    await nextHour(run);
    assert.equal(run.receiver.calls.length, 1);
    await nextHour(run);
    await nextHour(run);
    // The receiver answered 200 before its body broke, so it has the report.
    assert.deepEqual(await deliveries(run), [
      ["2026-12-06", "ready", "delivered", 2, null],
    ]);
    assert.equal(run.receiver.calls.length, 2);
  });

  test(`${store}: keeps reports without a webhook URL on the page only`, async () => {
    await using run = await lab({ store });
    assert.equal((await run.save({ ...TOKYO, destination: "" })).code, 200);
    await run.run();
    assert.equal(
      (await run.save({ ...TOKYO, destination: run.receiver.url })).code,
      200,
    );
    await nextHour(run);
    assert.equal(run.receiver.calls.length, 0);
    assert.deepEqual(await deliveries(run), [
      ["2026-12-06", "ready", "none", 0, null],
    ]);
    assert.match(await run.page(), /Not sent: no webhook URL/);
  });

  for (const [refusal, message, page] of [
    [
      "plan",
      "Wrong subscription plan",
      /the plan of the workspace does not include it/,
    ],
    [
      "permission",
      "You do not have permissions to see this report.",
      /the add-on does not have the permission/,
    ],
    ["unknown", "Forbidden", /Clockify refused the report and gave no reason/],
  ] as const)
    test(`${store}: a ${refusal} refusal of the report is stored once and sends nothing`, async () => {
      const transport = refusing(isReport, message);
      await using run = await lab({ store, transport });
      assert.equal(
        (await run.save({ ...TOKYO, destination: run.receiver.url })).code,
        200,
      );
      assert.deepEqual(await run.run(), [
        {
          status: "succeeded",
          result: {
            status: "done",
            built: { status: "forbidden", week: "2026-12-06" },
            sent: [],
          },
        },
      ]);
      assert.equal(transport.refused(), 2);
      await nextHour(run);
      assert.equal(transport.refused(), 2);
      const week = (await run.weeks()).at(0);
      assert.ok(week);
      assert.equal(week.status, "forbidden");
      assert.equal(week.refusal, refusal);
      assert.equal(run.receiver.calls.length, 0);
      assert.match(await run.page(), page);
    });

  test(`${store}: a report without amounts shows them as hidden`, async () => {
    const transport = refusing(amountShown, "Forbidden");
    await using run = await lab({ store, transport });
    assert.equal(
      (await run.save({ ...TOKYO, destination: run.receiver.url })).code,
      200,
    );
    await run.run();
    assert.equal(transport.refused(), 1);
    const report = JSON.parse(run.receiver.calls.at(0)?.body ?? "") as Sent;
    assert.deepEqual(report.totals, {
      seconds: 25_200,
      billableSeconds: 19_800,
      billableAmount: { kind: "hidden" },
    });
    assert.deepEqual(lines(report.users), [
      ["Mock User", 12_600, 9_000, "hidden"],
      ["Other User", 12_600, 10_800, "hidden"],
    ]);
    assert.match(await run.page(), /Hidden from the add-on/);
  });

  test(`${store}: without the user list the report shows user IDs`, async () => {
    const transport = refusing(
      (request) => new URL(request.url).pathname.endsWith("/users"),
      "You do not have permissions to list users.",
    );
    await using run = await lab({ store, transport });
    assert.equal((await run.save({ ...TOKYO, destination: "" })).code, 200);
    await run.run();
    const week = (await run.weeks()).at(0);
    assert.ok(week);
    assert.equal(week.status, "ready");
    const summary = JSON.parse(String(week.summary)) as Summary;
    assert.deepEqual(
      summary.users.map(({ subject }) => subject),
      [
        { kind: "unnamed", id: OWNER },
        { kind: "unnamed", id: "0000000000000000000000b2" },
      ],
    );
  });

  // A job read repeats a 5xx within its one budget (5 repeats), so it fails only after 6 answers.
  test(`${store}: a read that fails through its repeat budget is built again in the next hour`, async () => {
    let failing = 6;
    await using run = await lab({
      store,
      transport: (clock) => async (input, init) => {
        const request = new Request(input, init);
        if (failing > 0 && isReport(request)) {
          failing--;
          // The answer asks for no wait between the repeats. Their usual waits add up to half a minute.
          return new Response("unavailable", {
            status: 503,
            headers: { "retry-after": "0" },
          });
        }
        return clock.fetch(request);
      },
    });
    assert.equal(
      (await run.save({ ...TOKYO, destination: run.receiver.url })).code,
      200,
    );
    await run.run();
    const failed = (await run.weeks()).at(0);
    assert.ok(failed);
    assert.equal(failed.status, "failed");
    assert.equal(Number(failed.attempts), 1);
    assert.equal(failed.problem, "Clockify did not answer.");
    assert.match(
      await run.page(),
      /Clockify did not answer\. The add-on tries again in one hour\./,
    );
    assert.equal(run.receiver.calls.length, 0);
    assert.equal(failing, 0);
    await nextHour(run);
    assert.deepEqual(await deliveries(run), [
      ["2026-12-06", "ready", "delivered", 1, null],
    ]);
    assert.equal(Number((await run.weeks()).at(0)?.attempts), 2);
  });

  test(`${store}: the page says why the workspace cannot be read, until a good read`, async () => {
    let status = 0;
    await using run = await lab({
      store,
      transport: (clock) => async (input, init) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname;
        if (status && /\/workspaces\/[^/]+$/.test(path))
          return Response.json(
            { code: status, message: "No" },
            { status, headers: { "retry-after": "0" } },
          );
        return clock.fetch(request);
      },
    });
    assert.equal(
      (await run.save({ ...TOKYO, destination: run.receiver.url })).code,
      200,
    );
    for (const [code, problem] of [
      [503, "Clockify did not answer."],
      [403, "Clockify did not let the add-on read the workspace."],
    ] as const) {
      status = code;
      await nextHour(run);
      const page = (await run.page()).replace(/\s+/g, " ");
      assert.ok(
        page.includes(`${problem} The add-on tries again in one hour.`),
        page,
      );
      assert.deepEqual(await run.weeks(), []);
    }
    status = 0;
    await nextHour(run);
    assert.doesNotMatch(await run.page(), /tries again/);
    assert.equal((await run.weeks()).length, 1);
  });

  test(`${store}: waits out a rate-limited report read in the same run`, async () => {
    await using run = await lab({
      store,
      transport: firstReport(() =>
        Response.json(
          { code: 429, message: "Too many requests" },
          { status: 429, headers: { "retry-after": "0" } },
        ),
      ),
    });
    assert.equal((await run.save({ ...TOKYO, destination: "" })).code, 200);
    await run.run();
    const week = (await run.weeks()).at(0);
    assert.ok(week);
    assert.equal(week.status, "ready");
    assert.equal(Number(week.attempts), 1);
  });

  test(`${store}: keeps the newest 104 reports and deletes the oldest`, async () => {
    await using run = await lab({ store });
    // The job builds the report of the week from Sunday 2026-12-06. These are the 104 weeks before it.
    const before = (weeks: number) =>
      new Date(Date.parse("2026-12-06") - weeks * WEEK_MS)
        .toISOString()
        .slice(0, 10);
    const stored = Array.from({ length: 104 }, (_, index) => before(index + 1));
    await run.db.atomic(
      stored.map((day) =>
        sql(
          "INSERT INTO weekly_reports (workspace_id, addon_id, first_day, time_zone, report_id, status, attempts, problem, delivery, sends) VALUES (?, ?, ?, 'Asia/Tokyo', ?, 'failed', 24, 'Clockify did not answer.', 'none', 0)",
          [run.clock.workspaceId, run.clock.addonId, day, `report-${day}`],
        ),
      ),
    );
    assert.equal((await run.save({ ...TOKYO, destination: "" })).code, 200);
    await run.run();
    assert.deepEqual(
      (await run.weeks()).map((row) => row.first_day),
      ["2026-12-06", ...stored.slice(0, 103)].toReversed(),
    );
  });

  test(`${store}: removing the add-on deletes its settings, reports and jobs`, async () => {
    await using run = await lab({ store });
    assert.equal((await run.save({ ...TOKYO, destination: "" })).code, 200);
    await run.run();
    assert.equal((await run.weeks()).length, 1);
    const deleted = await run.clock.sendLifecycle("DELETED");
    assert.ok(deleted.ok, `${deleted.status} ${await deleted.text()}`);
    for (const table of [
      "report_settings",
      "weekly_reports",
      "clockify_job_subjects",
      "clockify_job_receipts",
    ])
      assert.deepEqual(
        await run.db.run(
          sql(`SELECT * FROM ${table} WHERE workspace_id = ?`, [
            run.clock.workspaceId,
          ]),
        ),
        [],
        table,
      );
  });
}
