import assert from "node:assert/strict";
import { test } from "node:test";
import { policy } from "@apet97/clockify115-sdk/behavior";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { projections } from "../src/generated/projections.js";
import { MAX_PERIOD_DAYS } from "../src/lib/periods.js";
import { amountText, type Summary } from "../src/lib/retainers.js";
import { APP, CLIENT, entry, HOUR, lab, OTHER, SITE, stores } from "./lab.js";

const DAY = 24 * HOUR;
/** The second user of the emulated workspace. */
const LEFT_USER = "0000000000000000000000b2";
const id = (n: number) => (0xe00 + n).toString(16).padStart(24, "0");

function active(summary: Summary | undefined) {
  assert.equal(summary?.kind, "active");
  return summary;
}

for (const store of stores) {
  test(`${store}: the settings form suggests the zone and today's date of the profile when the token names no zone`, async (t) => {
    const it = await lab(t, store);
    const { users } = it.clock.state as unknown as {
      users: { settings: { timeZone: string } }[];
    };
    // At any moment, at least one of these two has another date than UTC.
    for (const timeZone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      for (const user of users) user.settings.timeZone = timeZone;
      const html = await (await it.clock.sendComponent("/settings")).text();
      const today = dayIn(Date.now(), timeZone);
      assert.match(
        html,
        new RegExp(`name="timeZone"[^>]* value="${timeZone}"`),
      );
      assert.match(html, new RegExp(`name="startDay"[^>]* value="${today}"`));
    }
  });

  test(`${store}: an admin enters a name, and the ID only where two have the same name`, async (t) => {
    const it = await lab(t, store);
    const { projects } = it.clock.state as unknown as {
      projects: { id: string; name: string; archived: boolean }[];
    };
    const [site] = projects;
    const namesake = id(7);
    projects.push(
      { ...site!, id: id(6), archived: true },
      { ...site!, id: namesake, name: "Acme app" },
      { ...site!, id: id(8), name: "Old site", archived: true },
    );
    const refused = async (path: string, body: object) => {
      const { status, body: answer } = await it.action(path, body);
      return [status, (answer.errors as { id?: string } | undefined)?.id];
    };
    const text = async () =>
      (await (await it.clock.sendComponent("/settings")).text()).replaceAll(
        /<[^>]*>/g,
        " ",
      );
    const two =
      "2 have this name. Enter the ID at the end of its address in Clockify.";

    await it.save({ target: "project", id: " acme SITE " });
    await it.save({ target: "project", id: "Old site" });
    await it.save({ target: "client", id: "Acme" });
    await it.save({ target: "project", id: namesake });
    assert.deepEqual(
      (await it.totals()).map(({ retainer: { target } }) => target.id).sort(),
      [SITE, CLIENT, id(8), namesake].sort(),
      "The active project counts before the archived one with the same name.",
    );
    assert.doesNotMatch(await text(), /[0-9a-f]{24}/, "Each name is unique.");

    const valid = {
      hours: 1,
      period: "month",
      days: 30,
      startDay: "2026-01-01",
      timeZone: "UTC",
      rollover: "none",
    };
    assert.deepEqual(
      await refused("/actions/save", {
        ...valid,
        target: "project",
        id: "Acme app",
      }),
      [400, two],
    );
    assert.deepEqual(
      await refused("/actions/save", {
        ...valid,
        target: "client",
        id: "Acme site",
      }),
      [400, "No client has this name or ID."],
    );

    await it.save({ target: "project", id: APP });
    const page = await text();
    for (const shown of [APP, namesake])
      assert.ok(page.includes(`Acme app (project), ID ${shown}`), page);
    assert.ok(!page.includes(SITE), page);
    assert.deepEqual(
      await refused("/actions/remove", { target: "project", id: "Acme app" }),
      [400, two],
    );
    for (const removed of [namesake, "Acme app", "Acme site"])
      assert.equal(
        (await it.action("/actions/remove", { target: "project", id: removed }))
          .body.removed,
        1,
        removed,
      );
    assert.equal(
      (
        await it.action("/actions/remove", {
          target: "project",
          id: "Acme site",
        })
      ).body.removed,
      0,
    );
  });

  test(`${store}: webhooks count each entry once per version, in any order`, async (t) => {
    const it = await lab(t, store);
    await it.save({ target: "project", id: SITE });
    const now = Date.now();
    const used = async () => active((await it.totals())[0]).used;
    const first = entry(id(1), SITE, now - 3 * HOUR, now - HOUR);
    await it.deliver("NEW_TIME_ENTRY", first);
    await it.deliver("NEW_TIME_ENTRY", first);
    await it.deliver("TIME_ENTRY_UPDATED", first);
    assert.equal(
      await used(),
      2 * 3600,
      "Two deliveries of one version count once.",
    );
    await it.deliver(
      "TIME_ENTRY_UPDATED",
      entry(id(1), SITE, now - 3 * HOUR, now),
    );
    assert.equal(await used(), 3 * 3600, "A new version replaces the old one.");
    await it.late(
      "TIME_ENTRY_UPDATED",
      entry(id(1), SITE, now - 3 * HOUR, now - HOUR / 2),
    );
    assert.equal(
      await used(),
      3 * 3600,
      "A late delivery of an older version leaves the entry as Clockify has it.",
    );
    const deleted = entry(id(2), SITE, now - 5 * HOUR, now - 4 * HOUR);
    await it.deliver("TIME_ENTRY_DELETED", deleted);
    // Clockify can show a new entry late, so the add-on asks for this delivery again.
    await it.late("NEW_TIME_ENTRY", deleted, 500);
    assert.equal(
      await used(),
      3 * 3600,
      "A late creation does not undo a deletion.",
    );
    await it.deliver(
      "TIMER_STOPPED",
      entry(id(3), SITE, now - 2 * HOUR, now - HOUR),
    );
    await it.late(
      "NEW_TIMER_STARTED",
      entry(id(3), SITE, now - 2 * HOUR, null),
    );
    assert.equal(
      await used(),
      4 * 3600,
      "A late start does not reopen a stopped timer.",
    );
    await it.deliver(
      "NEW_TIMER_STARTED",
      entry(id(4), SITE, now - HOUR / 2, null),
    );
    const running = (await used()) - 4 * 3600;
    assert.ok(
      running >= 1800 && running < 1800 + 60,
      `A running timer counts until now: ${running}`,
    );
    await it.deliver("TIMER_STOPPED", entry(id(4), SITE, now - HOUR / 2, now));
    await it.deliver(
      "TIME_ENTRY_UPDATED",
      entry(id(1), OTHER, now - 3 * HOUR, now),
    );
    // Clockify reports an undone deletion with the old ID.
    await it.deliver("NEW_TIME_ENTRY", deleted);
    assert.equal(
      await used(),
      2.5 * 3600,
      "A move out of the project and a restore change the total.",
    );
    await it.deliver(
      "TIME_ENTRY_DELETED",
      entry(id(3), SITE, now - 2 * HOUR, now - HOUR),
    );
    assert.equal(
      await used(),
      1.5 * 3600,
      "A deleted entry leaves the total at once.",
    );
    await it.db.run(
      sql("UPDATE time_entries SET observed_at = observed_at + ?", [HOUR]),
    );
    await it.deliver(
      "TIME_ENTRY_UPDATED",
      entry(id(2), SITE, now - 5 * HOUR, now - 3 * HOUR),
    );
    assert.equal(
      await used(),
      1.5 * 3600,
      "A read that started before the stored one does not replace it.",
    );
  });

  test(`${store}: a retainer takes the values on its limits and refuses the next ones`, async (t) => {
    const it = await lab(t, store);
    for (const values of [
      { hours: 10_000, days: 1 },
      { days: MAX_PERIOD_DAYS },
      { amount: "0.01", currency: "USD" },
    ])
      await it.save({ target: "project", id: SITE, ...values });
    for (const [field, values] of [
      ["hours", { hours: 10_000.5 }],
      ["days", { days: 0 }],
      ["days", { days: MAX_PERIOD_DAYS + 1 }],
      ["amount", { amount: "0", currency: "USD" }],
    ] as const) {
      const { status, body } = await it.action("/actions/save", {
        target: "project",
        id: SITE,
        hours: 40,
        period: "days",
        days: 30,
        startDay: "2026-12-01",
        timeZone: "UTC",
        rollover: "none",
        ...values,
      });
      assert.equal(status, 400);
      assert.deepEqual(Object.keys(body.errors as object), [field]);
    }
  });

  test(`${store}: reconciliation finds a running timer whose start was never delivered`, async (t) => {
    const it = await lab(t, store);
    await it.save({ target: "project", id: SITE });
    it.change(entry(id(1), SITE, Date.now() - 2 * HOUR, null), true);
    await it.reconcile();
    const { used } = active((await it.totals())[0]);
    assert.ok(used >= 7200 && used < 7200 + 60, `The timer counts: ${used}`);
  });

  test(`${store}: reconciliation corrects missed, changed, moved and removed entries`, async (t) => {
    const now = Date.now();
    const it = await lab(t, store, {
      entries: [
        entry(id(1), SITE, now - 2 * DAY, now - 2 * DAY + 2 * HOUR),
        entry(id(2), SITE, now - DAY, now - DAY + HOUR),
        entry(id(4), OTHER, now - 4 * DAY, now - 4 * DAY + HOUR),
        entry(id(7), SITE, now - 3 * DAY, now - 3 * DAY + HOUR),
      ],
    });
    await it.save({ target: "project", id: SITE });
    const before = active((await it.totals())[0]);
    assert.deepEqual(
      before.retainer.reconciliation.kind === "done" &&
        before.retainer.reconciliation.corrected,
      6,
      "Four entries of this test and two that every emulated workspace has.",
    );
    await it.deliver("NEW_TIMER_STARTED", entry(id(3), SITE, now - HOUR, null));
    // Five changes without a webhook.
    it.change(entry(id(2), SITE, now - DAY, now - DAY + 1.5 * HOUR), true);
    it.change(entry(id(1), OTHER, now - 2 * DAY, now - DAY), true);
    it.change(entry(id(4), SITE, now - 4 * DAY, now - 4 * DAY + HOUR), true);
    it.change(entry(id(6), SITE, now - 2 * HOUR, now - HOUR), true);
    it.change(entry(id(7), SITE, now - 3 * DAY, now - 3 * DAY + HOUR), false);
    await it.reconcile();
    const after = active((await it.totals())[0]);
    assert.equal(
      after.retainer.reconciliation.kind === "done" &&
        after.retainer.reconciliation.corrected,
      5,
      "It corrects a changed entry and two moved ones, adds a missed one and removes a deleted one.",
    );
    const live = after.used - (1.5 + 1 + 1) * 3600;
    assert.ok(
      live >= 3600 && live < 3600 + 60,
      `Corrected, moved, missed and running entries count: ${live}`,
    );
  });

  test(`${store}: a client retainer counts the client's projects and takes amounts from the report`, async (t) => {
    const now = Date.now();
    const after = now - (now % DAY) + 20 * DAY;
    const entries = [
      entry(id(1), SITE, now - DAY, now - DAY + 2 * HOUR, 10_000),
      entry(id(2), APP, now - 2 * DAY, now - 2 * DAY + HOUR, 5_000),
      entry(id(3), OTHER, now - 3 * DAY, now - 3 * DAY + HOUR, 10_000),
      // The first hour after the period of 30 days that starts 10 days ago.
      entry(id(4), SITE, after, after + HOUR, 10_000),
    ];
    const it = await lab(t, store, { entries });
    await it.save({
      target: "client",
      id: CLIENT,
      amount: "1000",
      currency: "USD",
    });
    const summary = active((await it.totals())[0]);
    assert.equal(summary.used, 3 * 3600);
    assert.equal(amountText(summary.retainer), "$250.00 of $1,000.00");
    const page = await it.clock.sendComponent("/components/overview", {
      role: "member",
    });
    assert.match(
      await page.text(),
      /<th scope="row">Acme \(client\)<\/th><td>3\.0 h of 40\.0 h<\/td>/,
    );

    const hidden = await lab(t, store, { entries, amountsForbidden: true });
    await hidden.save({
      target: "client",
      id: CLIENT,
      amount: "1000",
      currency: "USD",
    });
    const withoutRates = active((await hidden.totals())[0]);
    assert.equal(
      withoutRates.used,
      3 * 3600,
      "Time totals stay when amounts are hidden.",
    );
    assert.equal(
      amountText(withoutRates.retainer),
      "$1,000.00 budget. Clockify hides rates from this add-on.",
    );
  });

  test(`${store}: carry adds the hours the previous period left unused`, async (t) => {
    const now = Date.now();
    const it = await lab(t, store, {
      entries: [entry(id(1), SITE, now - 20 * DAY, now - 20 * DAY + 6 * HOUR)],
    });
    await it.save({
      target: "project",
      id: SITE,
      hours: 10,
      startDay: new Date(now - 40 * DAY).toISOString().slice(0, 10),
      rollover: "carry",
    });
    const summary = active((await it.totals())[0]);
    assert.equal(summary.carried, 4 * 3600);
    assert.equal(summary.budget, 14 * 3600);
    assert.equal(summary.used, 0);
  });

  test(`${store}: settings check each retainer, members cannot change them, and removal deletes the data`, async (t) => {
    const it = await lab(t, store);
    const valid = {
      target: "project",
      id: SITE,
      hours: 1,
      period: "month",
      days: 30,
      startDay: "2026-01-01",
      timeZone: "UTC",
      rollover: "none",
    };
    for (const [change, errors] of [
      [{ target: "team" }, { target: "Select one option." }],
      [{ hours: "x" }, { hours: "Enter a number." }],
      [{ hours: 0 }, { hours: "Enter hours from more than 0 to 10000." }],
      [
        { period: "days", days: 93 },
        { days: "Enter a period from 1 to 92 days." },
      ],
      [
        { startDay: "2026-02-30" },
        { startDay: "Enter the start day as YYYY-MM-DD." },
      ],
      [{ timeZone: "Mars/Base" }, { timeZone: "Choose a valid time zone." }],
      [
        { amount: "10" },
        { currency: "Enter an amount and its currency together." },
      ],
      [
        { amount: "-5", currency: "USD" },
        { amount: "Enter an amount above zero." },
      ],
    ] as const) {
      const refused = await it.action("/actions/save", { ...valid, ...change });
      assert.deepEqual(
        [refused.status, refused.body.errors],
        [400, errors],
        JSON.stringify(change),
      );
    }
    const member = await it.clock.sendFromComponent("/actions/save", {
      method: "POST",
      role: "member",
      body: { target: "project", id: SITE },
    });
    assert.equal(member.status, 403);
    await it.save({ target: "project", id: SITE });
    const now = Date.now();
    await it.deliver(
      "NEW_TIME_ENTRY",
      entry(id(1), SITE, now - 2 * HOUR, now - HOUR),
    );
    assert.equal(
      (await it.action("/actions/remove", { target: "project", id: SITE })).body
        .removed,
      1,
    );
    assert.deepEqual(await it.totals(), []);
    assert.ok((await it.clock.sendLifecycle("DELETED")).ok);
    for (const table of [
      "retainers",
      "time_entries",
      "project_clients",
      "reconciliations",
    ])
      assert.deepEqual(
        await it.db.run(sql(`SELECT * FROM ${table}`)),
        [],
        table,
      );
  });
}

test("a webhook whose read is rate limited answers 500, so Clockify sends it again", async (t) => {
  const it = await lab(t, "sqlite");
  await it.save({ target: "project", id: SITE });
  const now = Date.now();
  const finished = entry(id(1), SITE, now - 2 * HOUR, now - HOUR);
  it.clock.inject({
    kind: "clockify-429",
    retryAfter: 0,
    remaining: 1,
    operation: "timeEntries.get",
  });
  await assert.rejects(it.deliver("NEW_TIME_ENTRY", finished), {
    actual: 500,
  });
  await it.deliver("NEW_TIME_ENTRY", finished);
  assert.equal(active((await it.totals())[0]).used, 3600);
});

test("reconciliation waits out a rate limit on each read and fails after the last wait", async (t) => {
  const it = await lab(t, "sqlite");
  await it.save({ target: "project", id: SITE });
  const reads = [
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
  await it.reconcile();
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
    operation: "workspaces.get",
  });
  await it.reconcile("failed");
});

test("a project list that Clockify sends in part leaves the clients of the projects as they are", async (t) => {
  let cut = false;
  const now = Date.now();
  const it = await lab(t, "sqlite", {
    entries: [entry(id(1), SITE, now - 3 * HOUR, now - HOUR)],
    transport: (clock) => async (input, init) => {
      const request = new Request(input, init);
      return cut && new URL(request.url).pathname.endsWith("/projects")
        ? Response.json([], { headers: { "Content-Range": "items */3" } })
        : clock.fetch(request);
    },
  });
  await it.save({ target: "client", id: CLIENT });
  assert.equal(active((await it.totals())[0]).used, 2 * 3600);
  cut = true;
  await it.reconcile("failed");
  assert.equal(active((await it.totals())[0]).used, 2 * 3600);
});

test("the projection keeps two of the longest periods, so a carry has its previous period", () => {
  assert.equal(projections.time_entries.since?.days, 2 * MAX_PERIOD_DAYS);
});

// The first release and the last published one, by their last migration.
for (const [store, from] of stores.flatMap((store) => [
  [store, 1] as const,
  [store, 2] as const,
]))
  test(`${store}: an upgrade from release ${from} keeps the hours, before and after the next reconciliation`, async (t) => {
    const now = Date.now();
    const held = [
      entry(id(1), SITE, now - DAY, now - DAY + 2 * HOUR),
      entry(id(2), APP, now - HOUR, null),
      // Its user left the workspace, so no list has it.
      {
        ...entry(id(4), SITE, now - 2 * DAY, now - 2 * DAY + 3 * HOUR),
        userId: LEFT_USER,
      },
    ];
    const it = await lab(t, store, {
      entries: held,
      // The emulator has no detailed report with the entry of a removed user, so only the list lacks the user.
      transport: (clock) => async (input, init) => {
        const request = new Request(input, init);
        const answer = await clock.fetch(request);
        if (!request.url.includes("/users?")) return answer;
        const users = (await answer.json()) as { readonly id: string }[];
        assert.ok(users.some((user) => user.id === LEFT_USER));
        const headers = new Headers(answer.headers);
        headers.delete("content-length");
        return Response.json(
          users.filter((user) => user.id !== LEFT_USER),
          { headers },
        );
      },
      // What the release stored: a finished entry, a running timer and a deleted entry.
      upgrade: {
        from,
        stored: ({ workspaceId }) => [
          sql(
            "INSERT INTO project_clients (workspace_id, project_id, client_id) VALUES (?, ?, ?), (?, ?, ?)",
            [workspaceId, SITE, CLIENT, workspaceId, APP, CLIENT],
          ),
          // Since migration 2, the client of a project holds the time of its read.
          ...(from === 2
            ? [sql("UPDATE project_clients SET observed_at = ?", [now - HOUR])]
            : []),
          ...held.map(({ id, projectId, timeInterval: { start, end } }) =>
            sql(
              "INSERT INTO entries (workspace_id, entry_id, project_id, state, started_at, seconds, version, source, observed_at) VALUES (?, ?, ?, ?, ?, ?, '', 'webhook', ?)",
              [
                workspaceId,
                id,
                projectId,
                end ? "finished" : "running",
                Date.parse(start),
                end ? (Date.parse(end) - Date.parse(start)) / 1000 : 0,
                now - HOUR,
              ],
            ),
          ),
          sql(
            "INSERT INTO entries (workspace_id, entry_id, project_id, state, started_at, seconds, version, source, observed_at) VALUES (?, ?, ?, 'deleted', ?, 0, '', 'webhook', ?)",
            [workspaceId, id(3), SITE, now - 2 * HOUR, now],
          ),
          sql(
            "INSERT INTO retainers (workspace_id, target_kind, target_id, target_name, budget_seconds, period_kind, period_days, start_day, time_zone, rollover, updated_at) VALUES (?, 'client', ?, 'Acme', 36000, 'days', 30, ?, 'UTC', 'none', 0)",
            [
              workspaceId,
              CLIENT,
              new Date(now - 10 * DAY).toISOString().slice(0, 10),
            ],
          ),
        ],
      },
    });
    const check = async (when: string) => {
      const live = active((await it.totals())[0]).used - 5 * 3600;
      assert.ok(live >= 3600 && live < 3600 + 60, `${when}: ${live}`);
    };
    await check("after the upgrade");
    await it.late(
      "TIME_ENTRY_UPDATED",
      entry(id(3), SITE, now - 2 * HOUR, now - HOUR),
    );
    await check("after a late webhook of the deleted entry");
    await it.reconcile();
    await check("after the reconciliation");
    await it.reconcile();
    await check("after a second reconciliation");
    assert.deepEqual(
      await it.db.run(sql("SELECT id FROM time_entries WHERE user_id = ''")),
      [],
      "The reconciliation gives each moved row its user.",
    );
  });
