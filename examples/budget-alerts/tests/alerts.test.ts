import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { policy } from "@apet97/clockify115-sdk/behavior";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import {
  alerts,
  configOf,
  evaluate,
  periodOf,
  type Budget,
  type Period,
} from "../src/lib/budgets.js";
import { ID_HEADER, SIGNATURE_HEADER } from "../src/lib/delivery.js";
import { alertLabel } from "../src/lib/views.js";
import {
  APP,
  DOCS,
  entry,
  HOUR,
  lab,
  OTHER,
  running,
  SECRET,
  SITE,
  stores,
} from "./lab.js";

type Lab = Awaited<ReturnType<typeof lab>>;
const DAY = 24 * HOUR;
/** The second user of the emulated workspace. */
const LEFT_USER = "0000000000000000000000b2";
const MINUTE = 60_000;
const id = (n: number) => (0xe00 + n).toString(16).padStart(24, "0");
const summary = (
  list: readonly { percent: number; crossing: number; unit: string }[],
) =>
  list.map(({ percent, crossing, unit }) => `${unit} ${percent}/${crossing}`);

for (const store of stores) {
  test(`${store}: each crossing raises one alert, whatever Clockify repeats`, async (t) => {
    const it = await lab(t, store);
    await it.configure();
    const now = Date.now();
    const first = entry(id(1), SITE, now - 2 * DAY, 6);
    await it.deliver("NEW_TIME_ENTRY", first);
    await it.deliver("NEW_TIME_ENTRY", first);
    await it.deliver("TIME_ENTRY_UPDATED", first);
    await it.recompute();
    assert.deepEqual(summary(await it.alerts()), ["time 50/1"]);
    await it.deliver("NEW_TIME_ENTRY", entry(id(2), SITE, now - DAY, 3));
    await it.deliver("NEW_TIME_ENTRY", entry(id(3), OTHER, now - DAY, 9));
    await it.recompute();
    const raised = await it.alerts();
    assert.deepEqual(summary(raised), ["time 50/1", "time 80/1"]);
    assert.deepEqual(
      raised.map(({ number, delivery, used, budget }) => [
        number,
        delivery,
        used,
        budget,
      ]),
      [
        [1, "delivered", 6 * 3600, 10 * 3600],
        [2, "delivered", 9 * 3600, 10 * 3600],
      ],
    );
    assert.equal(it.inbox.calls.length, 2, "Each alert is posted once.");
    for (const { headers, body } of it.inbox.calls) {
      const alert = raised.find(({ id }) => id === headers.get(ID_HEADER));
      assert.ok(alert, "The ID header names the alert.");
      const [stamp = "", mac] = String(headers.get(SIGNATURE_HEADER)).split(
        ",",
      );
      const timestamp = stamp.replace(/^t=/, "");
      assert.ok(Math.abs(Number(timestamp) - Date.now() / 1000) < 60);
      assert.equal(
        mac,
        "v1=" +
          createHmac("sha256", SECRET)
            .update(`${timestamp}.${body}`)
            .digest("hex"),
      );
      assert.deepEqual(JSON.parse(body), {
        id: alert.id,
        workspaceId: it.clock.workspaceId,
        project: { id: SITE, name: "Site" },
        budget: "time",
        threshold: alert.percent,
        used: alert.used,
        limit: 10 * 3600,
        currency: null,
        periodStart: "2000-01-01T00:00:00.000Z",
        periodEnd: null,
        crossing: 1,
        raisedAt: new Date(alert.raisedAt).toISOString(),
      });
    }
  });

  test(`${store}: a late delivery of an older version raises no alert`, async (t) => {
    const it = await lab(t, store);
    await it.configure();
    const start = Date.now() - 2 * DAY;
    await it.deliver("TIME_ENTRY_UPDATED", entry(id(1), SITE, start, 3));
    await it.late("NEW_TIME_ENTRY", entry(id(1), SITE, start, 9));
    assert.deepEqual(await it.alerts(), [], "No alert is raised.");
    assert.equal(it.inbox.calls.length, 0, "No alert is posted.");
    const site = (await it.budgets()).find(
      ({ projectId, unit }) => projectId === SITE && unit === "time",
    );
    assert.equal(
      site?.used,
      3 * 3600,
      "The total is the entry as Clockify has it.",
    );
    await it.deliver("TIME_ENTRY_UPDATED", entry(id(1), SITE, start, 9));
    assert.deepEqual(summary(await it.alerts()), ["time 50/1", "time 80/1"]);
    assert.equal(it.inbox.calls.length, 2);
    await it.db.run(
      sql("UPDATE time_entries SET observed_at = observed_at + ?", [HOUR]),
    );
    await it.deliver("TIME_ENTRY_UPDATED", entry(id(1), SITE, start, 10));
    assert.deepEqual(
      summary(await it.alerts()),
      ["time 50/1", "time 80/1"],
      "A read that started before the stored one does not replace it.",
    );
  });

  test(`${store}: a threshold arms again when use falls below it, and a new crossing raises a new alert`, async (t) => {
    const it = await lab(t, store);
    await it.configure();
    const start = Date.now() - 2 * DAY;
    await it.deliver("NEW_TIME_ENTRY", entry(id(1), SITE, start, 6));
    await it.deliver("TIME_ENTRY_UPDATED", entry(id(1), SITE, start, 4));
    await it.deliver("TIME_ENTRY_UPDATED", entry(id(1), SITE, start, 5));
    await it.deliver("TIME_ENTRY_DELETED", entry(id(1), SITE, start, 5));
    // Clockify can show a new entry late, so the add-on asks for this delivery again.
    await it.late("NEW_TIME_ENTRY", entry(id(1), SITE, start, 8), 500);
    assert.deepEqual(
      summary(await it.alerts()),
      ["time 50/1", "time 50/2"],
      "A late delivery of the deleted entry does not count it again.",
    );
    // Clockify reports an undone deletion with the old ID.
    await it.deliver("NEW_TIME_ENTRY", entry(id(1), SITE, start, 8));
    assert.deepEqual(summary(await it.alerts()), [
      "time 50/1",
      "time 50/2",
      "time 50/3",
      "time 80/1",
    ]);
    // A refusal of the add-on or a failure of Clockify says nothing about the entry, so the deletion must come again.
    for (const kind of ["expired-token", "server-error"] as const) {
      it.clock.inject({
        kind,
        operation: "timeEntries.get",
        caller: "addon",
        remaining: 100,
      });
      await it.late("TIME_ENTRY_DELETED", entry(id(1), SITE, start, 9), 500);
      it.clock.clearFaults();
    }
    // An old deletion arrives again. Without the read, the use falls to 0 and the next change crosses 50 % anew.
    await it.late("TIME_ENTRY_DELETED", entry(id(1), SITE, start, 9));
    await it.deliver("TIME_ENTRY_UPDATED", entry(id(1), SITE, start, 8.5));
    assert.equal((await it.alerts()).length, 4);
    await it.recompute();
    assert.equal((await it.alerts()).length, 4);
  });

  test(`${store}: a new budget period arms every threshold again`, async (t) => {
    const it = await lab(t, store);
    await it.configure();
    const ws = it.clock.workspaceId;
    const config = await configOf(it.db, ws);
    const [site] = (await it.budgets()).filter(({ unit }) => unit === "time");
    assert.ok(site);
    const budget: Budget = { ...site, reset: "week", resetDay: 1 };
    const week = (firstDay: string) =>
      periodOf(budget, "UTC", Date.parse(`${firstDay}T00:00:00Z`));
    const ledger = (n: number, startedAt: string, hours: number) =>
      sql(
        "INSERT INTO time_entries (workspace_id, id, user_id, project_id, billable, started_at, ended_at, observed_at, gone) VALUES (?, ?, ?, ?, 1, ?, ?, ?, 0)",
        [
          ws,
          id(n),
          it.clock.userId,
          SITE,
          Date.parse(startedAt),
          Date.parse(startedAt) + hours * HOUR,
          Date.now(),
        ],
      );
    const first = week("2026-12-07");
    const at = Date.parse("2026-12-10T12:00:00Z");
    // The project has no reset in Clockify, so the add-on sees the weekly budget once before the entry.
    const run = (period: Period, now: number, options = {}) =>
      evaluate(it.db, ws, budget, config, [{ period }], now, options);
    await run(first, at - HOUR, { reconciled: true });
    await it.db.atomic([ledger(1, "2026-12-08T09:00:00Z", 6)]);
    await run(first, at);
    await run(first, at + HOUR);
    await it.db.atomic([ledger(2, "2026-12-15T09:00:00Z", 5)]);
    const second = week("2026-12-14");
    await run(second, at + 7 * DAY);
    const raised = (await alerts(it.db, ws)).reverse();
    assert.deepEqual(summary(raised), ["time 50/1", "time 50/1"]);
    assert.deepEqual(
      raised.map(({ periodStart, used }) => [periodStart, used]),
      [
        [first.start, 6 * 3600],
        [second.start, 5 * 3600],
      ],
      "The second week counts only its own entry.",
    );
  });

  test(`${store}: an evaluation with an older time zone or period changes nothing`, async (t) => {
    const start = Date.parse("2026-12-08T09:00:00Z");
    const it = await lab(t, store);
    await it.configure();
    const ws = it.clock.workspaceId;
    const [site] = (await it.budgets()).filter(({ unit }) => unit === "time");
    assert.ok(site);
    const budget: Budget = { ...site, reset: "week", resetDay: 1 };
    const old = await configOf(it.db, ws);
    const moved = { ...old, timeZone: "Asia/Tokyo" };
    const now = Date.parse("2026-12-10T12:00:00Z");
    const reconciled = { reconciled: true };
    const run = (config: typeof old, at: number, options = {}) =>
      evaluate(
        it.db,
        ws,
        budget,
        config,
        [{ period: periodOf(budget, config.timeZone, at) }],
        at,
        options,
      );
    await it.db.run(
      sql(
        "INSERT INTO time_entries (workspace_id, id, user_id, started_at, ended_at, project_id, billable, observed_at, gone) VALUES (?, ?, 'user', ?, ?, ?, 1, ?, 0)",
        [ws, id(1), start, start + 9 * HOUR, SITE, start],
      ),
    );
    // 9 h of 10 h were there at setup. The zone moves, and a webhook that read the old zone ends later.
    await run(old, now, reconciled);
    await run(moved, now, reconciled);
    await run(old, now);
    const periodStart = async () =>
      (await it.budgets()).find(({ unit }) => unit === "time")?.periodStart;
    assert.equal(await periodStart(), Date.parse("2026-12-06T15:00:00Z"));
    // A webhook that read the new zone before the recompute did not read the entries of its period either.
    await run(old, now, reconciled);
    await run(moved, now);
    assert.equal(await periodStart(), Date.parse("2026-12-07T00:00:00Z"));
    // A slow webhook of last week ends after the first evaluation of this week.
    await run(old, now + 7 * DAY);
    await run(old, now);
    assert.equal(await periodStart(), Date.parse("2026-12-14T00:00:00Z"));
    assert.deepEqual(await alerts(it.db, ws), []);
  });

  test(`${store}: an ended week is compared with the estimate of its time, and a new threshold is new in every week`, async (t) => {
    const it = await lab(t, store);
    await it.configure();
    const ws = it.clock.workspaceId;
    const [site] = (await it.budgets()).filter(({ unit }) => unit === "time");
    assert.ok(site);
    const budget: Budget = { ...site, reset: "week", resetDay: 1 };
    const cut: Budget = { ...budget, amount: 5 * 3600 };
    const config = await configOf(it.db, ws);
    const now = Date.parse("2026-12-10T12:00:00Z");
    const later = now + 7 * DAY;
    const [first, second] = [now, later].map((at) => ({
      period: periodOf(budget, "UTC", at),
    }));
    assert.ok(first && second);
    const worked = (n: number, startedAt: string, hours: number) =>
      it.db.run(
        sql(
          "INSERT INTO time_entries (workspace_id, id, user_id, started_at, ended_at, project_id, billable, observed_at, gone) VALUES (?, ?, 'user', ?, ?, ?, 1, 0, 0)",
          [
            ws,
            id(n),
            Date.parse(startedAt),
            Date.parse(startedAt) + hours * HOUR,
            SITE,
          ],
        ),
      );
    const reconciled = { reconciled: true };
    await evaluate(it.db, ws, budget, config, [first], now, reconciled);
    // 4 h of 10 h in the first week and 4 h in the second, for which the estimate was cut to 5 h.
    await worked(1, "2026-12-08T09:00:00Z", 4);
    await worked(2, "2026-12-15T09:00:00Z", 4);
    await evaluate(it.db, ws, cut, config, [first, second], later, reconciled);
    const raised = async () =>
      (await alerts(it.db, ws))
        .reverse()
        .map(({ percent, periodStart, periodEnd, used, budget }) => [
          percent,
          periodStart,
          periodEnd,
          used / 3600,
          budget / 3600,
        ]);
    const end = second.period.start + 7 * DAY;
    const ofSecond = [
      [50, second.period.start, end, 4, 5],
      [80, second.period.start, end, 4, 5],
    ];
    assert.deepEqual(await raised(), ofSecond);

    // Both weeks are over the new threshold of 60 % of 5 h, and nobody saw them cross it.
    const added = { ...config, thresholds: [50, 60, 80, 100] };
    const again = later + HOUR;
    await evaluate(it.db, ws, cut, added, [second], later, reconciled);
    await evaluate(it.db, ws, cut, added, [first, second], again, reconciled);
    assert.deepEqual(
      (await raised()).filter(([percent]) => percent === 60),
      [],
    );
    const stored = await it.budgets();
    assert.equal(
      stored.find(({ unit }) => unit === "time")?.periodStart,
      second.period.start,
      "The page shows the week that runs.",
    );
  });

  test(`${store}: a recompute raises the alert of an ended week, also for time that arrives while another one runs`, async (t) => {
    const it = await lab(t, store);
    const weekly = { interval: "WEEKLY", dayOfWeek: "MONDAY", hour: 0 };
    const { projects } = it.clock.state;
    const at = projects.findIndex((row) => row.id === SITE);
    projects[at] = {
      ...projects[at],
      timeEstimate: {
        active: true,
        type: "MANUAL",
        estimate: "PT10H",
        includeNonBillable: true,
        resetOption: "WEEKLY",
      },
      estimateReset: weekly,
    } as never;
    await it.configure();
    const [site] = (await it.budgets()).filter(({ unit }) => unit === "time");
    assert.ok(site?.periodStart);
    // Wednesday of last week.
    const start = site.periodStart - 5 * DAY;
    const late = (n: number, hours: number) =>
      it.deliver(
        "NEW_TIME_ENTRY",
        entry(id(n), SITE, start + n * 4 * HOUR, hours),
      );
    await late(1, 4);
    await it.recompute();
    assert.deepEqual(await it.alerts(), [], "4 h of 10 h cross nothing.");
    // A webhook began a minute before this recompute, and ends after it has read which weeks to evaluate.
    it.meanwhile(async () => {
      it.later(-HOUR / 60);
      await late(2, 1.5);
      it.later(HOUR / 60);
    });
    await it.recompute();
    assert.deepEqual(await it.alerts(), [], "The next one evaluates its week.");
    await it.recompute();
    await late(3, 3);
    await it.recompute();
    await it.recompute();
    const raised = await it.alerts();
    assert.deepEqual(summary(raised), ["time 50/1", "time 80/1"]);
    for (const { periodStart, periodEnd } of raised)
      assert.deepEqual(
        [periodStart, periodEnd],
        [site.periodStart - 7 * DAY, site.periodStart],
      );
    assert.equal((await it.tables()).late_changes, 0);
    await late(4, 1);
    assert.equal((await it.tables()).late_changes, 1);
    assert.ok((await it.clock.sendLifecycle("DELETED")).ok);
    assert.equal((await it.tables()).late_changes, 0);
  });

  test(`${store}: a webhook during a recompute counts the budget as the last recompute did`, async (t) => {
    const now = Date.now();
    const it = await lab(t, store, {
      entries: [entry(id(1), SITE, now - 40 * DAY, 4)],
    });
    await it.configure();
    const site = async () => {
      const list = await it.budgets();
      const found = list.find(({ unit }) => unit === "time");
      return [found?.amount, found?.reset];
    };
    // 4 h of 10 h in total become 4 h of 2 h each month, and none of the 4 h are in this month.
    const { projects } = it.clock.state;
    const at = projects.findIndex((row) => row.id === SITE);
    projects[at] = {
      ...projects[at],
      timeEstimate: {
        active: true,
        type: "MANUAL",
        estimate: "PT2H",
        includeNonBillable: true,
        resetOption: "MONTHLY",
      },
      estimateReset: { interval: "MONTHLY", dayOfMonth: 1, hour: 0 },
    } as never;
    let during: unknown;
    it.meanwhile(async () => {
      await it.deliver("NEW_TIME_ENTRY", entry(id(2), SITE, now - HOUR, 0.5));
      during = await site();
    });
    await it.recompute();
    assert.deepEqual(during, [10 * 3600, "none"]);
    assert.deepEqual(await site(), [2 * 3600, "month"]);
    assert.deepEqual(await it.alerts(), []);
  });

  test(`${store}: parallel deliveries raise each threshold once, numbered without gaps`, async (t) => {
    const it = await lab(t, store);
    await it.configure();
    const start = Date.now() - 3 * DAY;
    await Promise.all(
      Array.from({ length: 5 }, (_, n) => [
        it.deliver(
          "NEW_TIME_ENTRY",
          entry(id(n + 1), SITE, start + n * 3 * HOUR, 2.5),
        ),
        it.deliver(
          "NEW_TIME_ENTRY",
          entry(id(n + 11), DOCS, start + n * 3 * HOUR + HOUR, 1),
        ),
      ]).flat(),
    );
    const raised = await it.alerts();
    for (const project of [SITE, DOCS])
      assert.deepEqual(
        raised
          .filter(({ projectId }) => projectId === project)
          .map(({ percent, crossing }) => `${percent}/${crossing}`),
        ["50/1", "80/1", "100/1"],
      );
    assert.deepEqual(
      raised.map(({ number }) => number),
      [1, 2, 3, 4, 5, 6],
    );
    assert.equal(it.inbox.calls.length, 6);
  });

  test(`${store}: recompute corrects missed, changed and removed entries`, async (t) => {
    const now = Date.now();
    const missed = entry(id(1), SITE, now - 3 * DAY, 3);
    const it = await lab(t, store, { entries: [missed] });
    await it.configure();
    const site = () =>
      it.budgets().then((list) => list.find(({ unit }) => unit === "time"));
    assert.equal((await site())?.used, 3 * 3600, "A missed entry counts.");
    await it.deliver("NEW_TIME_ENTRY", entry(id(2), SITE, now - 2 * DAY, 2));
    await it.deliver("NEW_TIMER_STARTED", running(id(3), SITE, now - HOUR));
    await it.recompute();
    const live = ((await site())?.used ?? 0) - 5 * 3600;
    assert.ok(
      live >= 3600 && live < 3600 + MINUTE,
      `A running timer counts until now: ${live}`,
    );
    assert.deepEqual(summary(await it.alerts()), ["time 50/1"]);
    it.change(entry(id(2), SITE, now - 2 * DAY, 2), false);
    it.change(running(id(3), SITE, now - HOUR), false);
    await it.recompute();
    assert.equal(
      (await site())?.used,
      3 * 3600,
      "Removed entries and timers do not count.",
    );
    await it.deliver("NEW_TIME_ENTRY", entry(id(4), SITE, now - DAY, 2));
    assert.deepEqual(summary(await it.alerts()), ["time 50/1", "time 50/2"]);
    await it.deliver("NEW_TIME_ENTRY", entry(id(5), SITE, now + 2 * DAY, 9));
    await it.recompute();
    assert.equal(
      (await site())?.used,
      5 * 3600,
      "An entry counts once it has started.",
    );
    assert.equal((await it.alerts()).length, 2);
  });

  test(`${store}: a money budget reads the billable amount from the report totals`, async (t) => {
    const now = Date.now();
    const it = await lab(t, store, {
      entries: [entry(id(2), APP, now - 2 * DAY, 0.5, 9_999)],
    });
    await it.configure();
    it.change(entry(id(1), APP, now - 3 * DAY, 5, 10_000), true);
    await it.recompute();
    const app = (await it.budgets()).find(({ unit }) => unit === "money");
    assert.deepEqual(app?.spent, {
      kind: "known",
      minor: 55_000,
      currency: "USD",
    });
    const raised = await it.alerts();
    assert.deepEqual(summary(raised), ["money 50/1"]);
    assert.equal(raised[0]?.currency, "USD");
    const page = await it.clock.sendComponent("/components/alerts");
    const html = await page.text();
    assert.match(
      html,
      /<th scope="row">App<\/th><td>\$1,000\.00<\/td><td>\$550\.00 \(55 %\)<\/td>/,
    );
    assert.match(html, /\$550\.00 of \$1,000\.00/);
  });

  test(`${store}: a money budget without entries or with hidden rates raises nothing`, async (t) => {
    const empty = await lab(t, store);
    await empty.configure();
    assert.deepEqual(
      (await empty.budgets()).find(({ unit }) => unit === "money")?.spent,
      { kind: "known", minor: 0, currency: null },
    );
    const hidden = await lab(t, store, {
      entries: [entry(id(1), APP, Date.now() - 3 * DAY, 9, 20_000)],
      amountsForbidden: true,
    });
    await hidden.configure();
    const app = (await hidden.budgets()).find(({ unit }) => unit === "money");
    assert.deepEqual(app?.spent, { kind: "hidden" });
    assert.equal(app.used, null);
    assert.deepEqual(await hidden.alerts(), []);
    assert.match(
      await (await hidden.clock.sendComponent("/components/alerts")).text(),
      /Clockify hides rates from this add-on\./,
    );
  });

  test(`${store}: thresholds that use had reached before setup are shown and not posted`, async (t) => {
    const start = Date.now() - 2 * DAY;
    const it = await lab(t, store, {
      entries: [entry(id(1), SITE, start, 9)],
    });
    await it.configure();
    assert.deepEqual(
      await it.alerts(),
      [],
      "Saving the settings raises no alert.",
    );
    assert.equal(it.inbox.calls.length, 0);
    assert.match(
      await (await it.clock.sendComponent("/components/alerts")).text(),
      /<th scope="row">Site<\/th><td>[^<]*<\/td><td>9\.0 h \(90 %\), already over 80 % at setup<\/td>/,
    );
    await it.deliver(
      "NEW_TIME_ENTRY",
      entry(id(2), SITE, start + 10 * HOUR, 1),
    );
    assert.deepEqual(summary(await it.alerts()), ["time 100/1"]);
    assert.equal(it.inbox.calls.length, 1, "A later crossing is posted.");
  });

  test(`${store}: an alert that the receiver refuses or may have taken is not sent again`, async (t) => {
    const it = await lab(t, store);
    await it.configure();
    const start = Date.now() - 2 * DAY;
    it.inbox.answerNext(422);
    await it.deliver("NEW_TIME_ENTRY", entry(id(1), SITE, start, 5));
    await it.alerts();
    it.inbox.answerNext(503);
    await it.deliver("NEW_TIME_ENTRY", entry(id(2), SITE, start + DAY, 3));
    await it.recompute();
    assert.deepEqual(
      (await it.alerts()).map(({ delivery, reason }) => [delivery, reason]),
      [
        ["refused", "The receiver answered HTTP 422."],
        ["uncertain", "The receiver answered HTTP 503."],
      ],
    );
    it.later(DAY);
    await it.recompute();
    assert.equal(it.inbox.calls.length, 2);
    await it.configure({ destination: "" });
    await it.deliver("NEW_TIME_ENTRY", entry(id(3), SITE, start + HOUR, 2));
    assert.deepEqual(
      (await it.alerts()).map(({ delivery }) => delivery),
      ["refused", "uncertain", "unsent"],
    );
    assert.equal(it.inbox.calls.length, 2);
  });

  test(`${store}: an alert that has to wait or that a wrong address refused still arrives`, async (t) => {
    const it = await lab(t, store);
    await it.configure();
    const start = Date.now() - 2 * DAY;
    it.inbox.answerNext({ status: 429, retryAfter: 600 });
    await it.deliver("NEW_TIME_ENTRY", entry(id(1), SITE, start, 5));
    await it.settled("alerts");
    await it.recompute();
    await it.settled("alerts");
    assert.equal(it.inbox.calls.length, 1, "The receiver asked to wait.");
    it.later(10 * MINUTE);
    await it.recompute();
    assert.deepEqual(
      (await it.alerts()).map(({ delivery }) => delivery),
      ["delivered"],
    );
    it.inbox.answerNext(404);
    await it.deliver("NEW_TIME_ENTRY", entry(id(2), SITE, start + DAY, 3));
    await it.settled("alerts");
    const [waiting] = await alerts(it.db, it.clock.workspaceId);
    assert.deepEqual(
      [waiting?.delivery, waiting?.reason],
      ["pending", "The receiver answered HTTP 404."],
    );
    await it.recompute();
    await it.settled("alerts");
    assert.equal(it.inbox.calls.length, 3, "It is not due yet.");
    await it.configure({ destination: it.inbox.origin + "/right", secret: "" });
    await it.settled("alerts");
    assert.deepEqual(
      (await it.alerts()).map(({ delivery }) => delivery),
      ["delivered", "delivered"],
    );
    const posts = it.inbox.calls.map(({ path, body }) => [path, body]);
    assert.deepEqual(
      posts.map(([path]) => path),
      ["/alerts", "/alerts", "/alerts", "/right"],
    );
    assert.equal(posts[0]?.[1], posts[1]?.[1]);
    assert.equal(posts[2]?.[1], posts[3]?.[1]);
  });

  test(`${store}: an alert goes to the URL that is saved when it is sent, and one that cannot go stops no other`, async (t) => {
    const it = await lab(t, store);
    await it.configure();
    const start = Date.now() - 2 * DAY;
    // Four alerts wait, so one run sends them.
    it.inbox.answerNext({ status: 429, retryAfter: 600 });
    await it.deliver("NEW_TIME_ENTRY", entry(id(1), SITE, start, 10));
    await it.settled("alerts");
    await it.deliver("NEW_TIME_ENTRY", entry(id(2), DOCS, start + DAY, 2));
    await it.settled("alerts");
    assert.equal(it.inbox.calls.length, 1);
    await it.db.run(
      sql("UPDATE alerts SET alert_id = 'not an ID' WHERE number = 1"),
    );
    it.later(10 * MINUTE);
    const change = {
      thresholds: "50, 80, 100",
      destination: it.inbox.origin + "/right",
      secret: "",
      timeZone: "UTC",
    };
    it.inbox.answer = async ({ path }) => {
      if (path === "/alerts")
        assert.equal(
          (await it.action("/actions/configure", change)).status,
          200,
        );
      return 204;
    };
    await it.recompute();
    await it.settled("alerts", "failed");
    assert.deepEqual(
      (await alerts(it.db, it.clock.workspaceId))
        .reverse()
        .map(({ id, delivery }) => [id === "not an ID", delivery]),
      [
        [true, "pending"],
        [false, "delivered"],
        [false, "delivered"],
        [false, "delivered"],
      ],
    );
    assert.deepEqual(
      it.inbox.calls.map(({ path }) => path),
      ["/alerts", "/alerts", "/right", "/right"],
    );
  });

  for (const [when, next] of Object.entries({
    "at once when an admin saves the same settings again": (it: Lab) =>
      it.configure({ secret: "" }),
    "later when the address works again": (it: Lab) => {
      it.later(5 * MINUTE);
      return it.recompute();
    },
  }))
    test(`${store}: an alert that the address refused goes out ${when}`, async (t) => {
      const it = await lab(t, store);
      await it.configure();
      it.inbox.answerNext(404);
      const start = Date.now() - 2 * DAY;
      await it.deliver("NEW_TIME_ENTRY", entry(id(1), SITE, start, 5));
      await it.settled("alerts");
      assert.equal(it.inbox.calls.length, 1);
      await next(it);
      await it.settled("alerts");
      assert.deepEqual(
        (await it.alerts()).map(({ delivery }) => delivery),
        ["delivered"],
      );
      assert.deepEqual(
        it.inbox.calls.map(({ path }) => path),
        ["/alerts", "/alerts"],
      );
    });

  test(`${store}: an alert whose send was cut off does not hold up the others after the URL changed`, async (t) => {
    const it = await lab(t, store);
    await it.configure();
    const start = Date.now() - 2 * DAY;
    await it.deliver("NEW_TIME_ENTRY", entry(id(1), SITE, start, 5));
    await it.alerts();
    // What a process that stops during the send leaves.
    await it.db.atomic([
      sql(
        "UPDATE clockify_addon_deliveries SET state = 'sending', claim = 'gone', due_at = 0",
      ),
      sql("UPDATE alerts SET delivery = 'pending'"),
    ]);
    await it.configure({ destination: it.inbox.origin + "/right", secret: "" });
    await it.settled("alerts");
    await it.deliver("NEW_TIME_ENTRY", entry(id(2), SITE, start + DAY, 3));
    assert.deepEqual(
      (await it.alerts()).map(({ delivery }) => delivery),
      ["uncertain", "delivered"],
    );
    assert.equal(it.inbox.calls.length, 2);
  });

  test(`${store}: a delivery run that starts again does not send an alert twice`, async (t) => {
    const it = await lab(t, store);
    await it.configure();
    await it.deliver(
      "NEW_TIME_ENTRY",
      entry(id(1), SITE, Date.now() - 2 * DAY, 5),
    );
    assert.deepEqual(
      (await it.alerts()).map(({ delivery }) => delivery),
      ["delivered"],
    );
    await it.db.run(
      sql("UPDATE alerts SET delivery = 'pending' WHERE workspace_id = ?", [
        it.clock.workspaceId,
      ]),
    );
    await it.recompute();
    assert.deepEqual(
      (await it.alerts()).map(({ delivery }) => delivery),
      ["delivered"],
      "The run reads the recorded answer instead of posting again.",
    );
    assert.equal(it.inbox.calls.length, 1);
  });

  test(`${store}: admins acknowledge alerts on the page, and uninstalling deletes every row`, async (t) => {
    const it = await lab(t, store);
    await it.configure();
    await it.deliver(
      "NEW_TIME_ENTRY",
      entry(id(1), SITE, Date.now() - 2 * DAY, 9),
    );
    const raised = await it.alerts();
    assert.equal(raised.length, 2);
    const [half, most] = raised;
    assert.ok(half && most);
    const page = await (
      await it.clock.sendComponent("/components/alerts")
    ).text();
    assert.match(page, /<th scope="row">Site<\/th><td>10\.0 h<\/td>/);
    assert.match(page, /<th scope="row">2<\/th><td>Site<\/td>/);
    assert.ok(page.includes(alertLabel(half)), "The form offers each alert.");
    const acknowledge = (alerts: readonly string[]) =>
      it.action("/actions/acknowledge", { alerts });
    assert.deepEqual((await acknowledge([alertLabel(half)])).body, {
      message: "Acknowledged 1 alert.",
      acknowledged: 1,
    });
    assert.equal(
      (await acknowledge([alertLabel(half), alertLabel(most)])).body
        .acknowledged,
      1,
    );
    const unknown = await acknowledge(["Alert 9: Site"]);
    assert.equal(unknown.status, 400);
    assert.deepEqual(unknown.body, {
      errors: { alerts: "Select only the listed options." },
    });
    assert.ok(
      (await it.alerts()).every(({ acknowledgedAt }) => acknowledgedAt),
    );
    assert.equal(
      (
        await it.clock.sendFromComponent("/actions/acknowledge", {
          method: "POST",
          body: { alerts: [alertLabel(half)] },
          role: "member",
        })
      ).status,
      403,
    );
    assert.ok((await it.clock.sendLifecycle("DELETED")).ok);
    assert.deepEqual(await it.tables(), {
      config: 0,
      budgets: 0,
      time_entries: 0,
      late_changes: 0,
      thresholds: 0,
      alerts: 0,
    });
  });

  test(`${store}: the form offers an old alert too, when the newer ones are acknowledged`, async (t) => {
    const it = await lab(t, store);
    await it.db.atomic(
      Array.from({ length: 102 }, (_, index) =>
        sql(
          "INSERT INTO alerts (workspace_id, alert_id, number, project_id, project_name, unit, percent, period_start, crossing, used, budget, raised_at, delivery) VALUES (?, ?, ?, ?, 'Site', 'time', 50, 0, ?, 18000, 36000, ?, 'unsent')",
          [
            it.clock.workspaceId,
            crypto.randomUUID(),
            index + 1,
            SITE,
            index + 1,
            Date.now(),
          ],
        ),
      ),
    );
    const label = (number: number) =>
      `Alert ${number}: 50 % of the time budget of Site`;
    const offered = async () => {
      const page = await it.clock.sendComponent("/components/alerts");
      const html = await page.text();
      const alerts = new Set(
        [...html.matchAll(/value="(Alert \d+: [^"]+)"/g)].map(
          ([, value]) => value,
        ),
      );
      // Only a full list says that more alerts can follow.
      assert.equal(html.includes("The newest 100."), alerts.size === 100);
      return alerts;
    };
    const newest = await offered();
    assert.equal(newest.size, 100);
    assert.equal(newest.has(label(2)), false);
    const acknowledge = async (...numbers: number[]) =>
      (
        await it.action("/actions/acknowledge", {
          alerts: numbers.map(label),
        })
      ).body;
    assert.deepEqual(await acknowledge(102, 101), {
      message: "Acknowledged 2 alerts.",
      acknowledged: 2,
    });
    assert.ok((await offered()).has(label(2)));
    // Another admin's page still offers 101.
    assert.deepEqual(await acknowledge(101, 2, 1), {
      message: "Acknowledged 2 alerts.",
      acknowledged: 2,
    });
    const rest = await offered();
    assert.equal(rest.size, 98);
    assert.equal(rest.has(label(1)), false);
  });

  test(`${store}: settings check each field and keep the saved secret until it is replaced or cleared`, async (t) => {
    const it = await lab(t, store);
    const valid = {
      thresholds: "50, 80, 100",
      destination: it.inbox.origin + "/alerts",
      secret: SECRET,
      timeZone: "Europe/Berlin",
    };
    for (const [change, errors] of [
      [
        { thresholds: "0, 50" },
        {
          thresholds:
            "Enter up to 10 whole percentages from 1 to 1000, separated by commas.",
        },
      ],
      [
        { destination: "https://localhost/alerts" },
        { destination: /^Enter an https address on a public host \(.+\)\.$/ },
      ],
      [
        { destination: "http://example.com/alerts" },
        { destination: /^Enter an https address on a public host \(.+\)\.$/ },
      ],
      [
        { secret: "" },
        { secret: "Enter a signing secret of at least 32 characters." },
      ],
      [{ secret: "short" }, { secret: "Use at least 32 characters." }],
      [
        { "secret:clear": "true" },
        { secret: "Enter a new secret or clear the saved one, not both." },
      ],
      [{ timeZone: "Mars/Olympus" }, { timeZone: "Choose a valid time zone." }],
    ] as const) {
      const refused = await it.action("/actions/configure", {
        ...valid,
        ...change,
      });
      assert.equal(refused.status, 400, JSON.stringify(change));
      const shown = refused.body.errors as Record<string, string>;
      assert.deepEqual(Object.keys(shown), Object.keys(errors));
      for (const [field, expected] of Object.entries(errors))
        if (typeof expected === "string") assert.equal(shown[field], expected);
        else assert.match(shown[field] ?? "", expected);
    }
    assert.equal(
      (
        await it.clock.sendFromComponent("/actions/configure", {
          method: "POST",
          body: valid,
          role: "member",
        })
      ).status,
      403,
    );
    await it.configure({ ...valid, secret: ` ${SECRET} ` });
    await it.configure({ ...valid, thresholds: "90,60", secret: "" });
    assert.deepEqual(await configOf(it.db, it.clock.workspaceId), {
      thresholds: [60, 90],
      destination: valid.destination,
      timeZone: "Europe/Berlin",
      saves: 2,
    });
    const settings = await (await it.clock.sendComponent("/settings")).text();
    assert.ok(!settings.includes(SECRET), "The page never shows the secret.");
    assert.ok(
      settings.includes("Status: set."),
      "The page says a secret is saved.",
    );
    const input = /<input[^>]* name="secret"[^>]*>/.exec(settings)?.[0] ?? "";
    assert.match(input, / type="password"/, "The field hides what is typed.");
    assert.doesNotMatch(input, / value=/, "The field is always empty.");
    const needed = await it.action("/actions/configure", {
      ...valid,
      secret: "",
      "secret:clear": "true",
    });
    assert.deepEqual(
      [needed.status, needed.body.errors],
      [400, { secret: "Enter a signing secret of at least 32 characters." }],
      "A webhook URL needs a secret, so the secret is not cleared.",
    );
    await it.configure({ ...valid, destination: "", secret: "" });
    assert.ok(
      (await (await it.clock.sendComponent("/settings")).text()).includes(
        "Status: set.",
      ),
      "An empty field keeps the saved secret.",
    );
    assert.ok(
      !JSON.stringify(
        await it.db.run(sql("SELECT * FROM clockify_addon_data")),
      ).includes(SECRET),
      "The database holds the secret only encrypted.",
    );
    await it.configure({ destination: "", secret: "", "secret:clear": "true" });
    const cleared = await (await it.clock.sendComponent("/settings")).text();
    assert.ok(
      cleared.includes("Status: not set."),
      "The page says no secret is saved.",
    );
  });
}

/** The start of the only period of a budget without a reset. */
const LIFETIME = Date.parse("2000-01-01T00:00:00Z");
// The first release and the last published one, by their last migration.
for (const [store, from] of stores.flatMap((store) => [
  [store, 1] as const,
  [store, 2] as const,
]))
  test(`${store}: an upgrade from release ${from} keeps the use and the alerts, before and after the next recompute`, async (t) => {
    const now = Date.now();
    const held = [
      entry(id(1), SITE, now - DAY, 2),
      running(id(2), SITE, now - HOUR),
      // Its user leaves the workspace after the upgrade, so no list has it.
      { ...entry(id(4), SITE, now - DAY, 3), userId: LEFT_USER },
    ];
    const it = await lab(t, store, {
      entries: held,
      upgrade: {
        from,
        // What the release stored: a budget at 60 % with its first alert, a finished entry, a running timer and a
        // deleted entry.
        stored: ({ workspaceId }) => [
          sql(
            "INSERT INTO config (workspace_id, thresholds, time_zone, evaluated_at) VALUES (?, '50, 80, 100', 'UTC', ?)",
            [workspaceId, now - HOUR],
          ),
          sql(
            "INSERT INTO budgets (workspace_id, project_id, unit, project_name, amount, billable_only, expenses, reset, reset_month, reset_day, reset_hour, period_start, used) VALUES (?, ?, 'time', 'Site', 36000, 0, 0, 'none', 1, 1, 0, ?, 21600)",
            [workspaceId, SITE, LIFETIME],
          ),
          // Since migration 2, a budget holds the time zone and the reset of its last evaluation.
          ...(from === 2
            ? [sql("UPDATE budgets SET schedule = 'UTC|none'")]
            : []),
          ...(
            [
              [50, "crossed", 1],
              [80, "armed", 0],
              [100, "armed", 0],
            ] as const
          ).map(([percent, state, crossings]) =>
            sql(
              "INSERT INTO thresholds (workspace_id, project_id, unit, percent, period_start, state, crossings) VALUES (?, ?, 'time', ?, ?, ?, ?)",
              [workspaceId, SITE, percent, LIFETIME, state, crossings],
            ),
          ),
          sql(
            "INSERT INTO alerts (workspace_id, alert_id, number, project_id, project_name, unit, percent, period_start, crossing, used, budget, raised_at, delivery) VALUES (?, 'first', 1, ?, 'Site', 'time', 50, ?, 1, 21600, 36000, ?, 'unsent')",
            [workspaceId, SITE, LIFETIME, now - HOUR],
          ),
          ...held.map(({ id, timeInterval: { start, end } }) =>
            sql(
              "INSERT INTO entries (workspace_id, entry_id, project_id, billable, state, started_at, seconds, version, source, observed_at) VALUES (?, ?, ?, 1, ?, ?, ?, '', 'webhook', ?)",
              [
                workspaceId,
                id,
                SITE,
                end ? "finished" : "running",
                Date.parse(start),
                end ? (Date.parse(end) - Date.parse(start)) / 1000 : 0,
                now - HOUR,
              ],
            ),
          ),
          sql(
            "INSERT INTO entries (workspace_id, entry_id, project_id, billable, state, started_at, seconds, version, source, observed_at) VALUES (?, ?, ?, 1, 'deleted', ?, 0, '', 'webhook', ?)",
            [workspaceId, id(3), SITE, now - 2 * HOUR, now],
          ),
        ],
      },
    });
    assert.deepEqual(
      (
        await it.db.run(
          sql(
            "SELECT id, billable, gone, ended_at - started_at AS length FROM time_entries ORDER BY id",
          ),
        )
      ).map(({ length, ...row }) => ({
        ...row,
        length: length === null ? null : Number(length),
      })),
      [
        { id: id(1), billable: 1, gone: 0, length: 2 * HOUR },
        { id: id(2), billable: 1, gone: 0, length: null },
        { id: id(3), billable: 1, gone: 1, length: null },
        { id: id(4), billable: 1, gone: 0, length: 3 * HOUR },
      ],
    );
    const check = async (when: string) => {
      const site = (await it.budgets()).find(({ unit }) => unit === "time");
      const live = (site?.used ?? 0) - 5.5 * 3600;
      assert.ok(live >= 3600 && live < 3600 + 60, `${when}: ${live}`);
      assert.equal(site?.overAtSetup.kind, "none", `${when}: no new setup`);
    };
    await it.late("TIME_ENTRY_UPDATED", entry(id(3), SITE, now - 2 * HOUR, 1));
    // Half an hour more counts at once, not only after the next recompute.
    await it.deliver("TIME_ENTRY_UPDATED", entry(id(1), SITE, now - DAY, 2.5));
    await check("after webhooks of a deleted and of an edited entry");
    const { users } = it.clock.state;
    users.splice(
      users.findIndex((user) => user.id === LEFT_USER),
      1,
    );
    await it.recompute();
    await check("after the recompute");
    await it.recompute();
    await check("after a second recompute");
    assert.deepEqual(summary(await it.alerts()), ["time 50/1"]);
    await it.deliver("NEW_TIME_ENTRY", entry(id(5), SITE, now - 4 * HOUR, 2));
    assert.deepEqual(summary(await it.alerts()), ["time 50/1", "time 80/1"]);
  });

test("a project list that Clockify sends in part drops no budget", async (t) => {
  const it = await lab(t, "sqlite");
  await it.configure();
  const known = await it.budgets();
  assert.ok(known.length);
  it.cutProjects();
  await it.recompute("failed");
  assert.deepEqual(await it.budgets(), known);
});

test("recompute waits out a rate limit on each read and fails after the last wait", async (t) => {
  const it = await lab(t, "sqlite");
  await it.configure();
  const reads = [
    "users.list",
    "timeEntries.listForUser",
    "workspaces.get",
    "projects.list",
    "reports.detailed",
  ];
  for (const operation of reads)
    it.clock.inject({
      kind: "clockify-429",
      retryAfter: 0,
      remaining: 1,
      operation,
    });
  const before = it.clock.requests.length;
  await it.recompute();
  for (const operation of reads)
    assert.deepEqual(
      it.clock.requests
        .slice(before)
        .filter(({ action }) => action === operation)
        .map(({ status }) => status)
        .slice(0, 2),
      [429, 200],
      operation,
    );
  it.clock.inject({
    kind: "clockify-429",
    retryAfter: 0,
    remaining: policy.addon.waits + 1,
    operation: "projects.list",
  });
  await it.recompute("failed");
});
