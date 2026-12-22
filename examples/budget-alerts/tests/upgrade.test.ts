// Release 1 of this add-on is installed in workspaces. These tests start on its tables, which migration 1 makes, with
// the rows that it stored, so they fail when a change of the tables forgets the installations that exist.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { sql, type SqlStatement } from "@apet97/clockify-addon-sdk/stores/sql";
import { alerts } from "../src/lib/budgets.js";
import { ID_HEADER, SIGNATURE_HEADER } from "../src/lib/delivery.js";
import { entry, HOUR, lab, SECRET, SITE, stores } from "./lab.js";

const RAISED = Date.UTC(2026, 11, 1, 8);
/** After this many sends to one address, an alert waits for an admin. */
const SENDS = 10;
const NEW_SECRET = "a-newer-secret-of-more-than-thirty-two-characters";
const alertId = (number: number) =>
  `00000000-0000-4000-8000-00000000000${number}`;
/** One alert in each state of release 1: its delivery, the reason and when an admin acknowledged it. */
const RAISED_BEFORE = [
  ["delivered", null, RAISED + HOUR],
  ["refused", "HTTP 404", null],
  ["uncertain", "HTTP 502", null],
  ["unsent", null, null],
  ["pending", null, null],
] as const;

function stored(site: {
  readonly workspaceId: string;
  readonly destination: string;
}): SqlStatement[] {
  return [
    sql(
      "INSERT INTO config (workspace_id, thresholds, destination, secret, time_zone, evaluated_at) VALUES (?, '60, 90', ?, ?, 'Europe/Berlin', ?)",
      [site.workspaceId, site.destination, SECRET, RAISED],
    ),
    ...RAISED_BEFORE.map(([delivery, reason, acknowledgedAt], index) =>
      sql(
        "INSERT INTO alerts (workspace_id, alert_id, number, project_id, project_name, unit, percent, period_start, crossing, used, budget, currency, raised_at, delivery, reason, acknowledged_at) VALUES (?, ?, ?, ?, 'Site', 'time', 60, 0, ?, 21600, 36000, NULL, ?, ?, ?, ?)",
        [
          site.workspaceId,
          alertId(index + 1),
          index + 1,
          SITE,
          index + 1,
          RAISED,
          delivery,
          reason,
          acknowledgedAt,
        ],
      ),
    ),
  ];
}

type Lab = Awaited<ReturnType<typeof lab>>;

/** The alerts of the workspace, oldest first: number, delivery, reason and when an admin acknowledged it. */
const listed = async (it: Lab) =>
  (await alerts(it.db, it.clock.workspaceId))
    .reverse()
    .map(({ number, delivery, reason, acknowledgedAt }) => [
      number,
      delivery,
      reason,
      acknowledgedAt,
    ]);

/** Whether the tables hold this text where a person who reads the database sees it. */
async function readable(it: Lab, text: string): Promise<boolean> {
  const rows = await Promise.all(
    ["config", "clockify_addon_data"].map((table) =>
      it.db.run(sql(`SELECT * FROM ${table}`)),
    ),
  );
  return JSON.stringify(rows).includes(text);
}

/** The IDs of the alerts that the receiver got. Each has the signature of `secret`. */
function received(it: Lab, secret: string): (string | null)[] {
  return it.inbox.calls.map(({ headers, body }) => {
    const header = String(headers.get(SIGNATURE_HEADER));
    const timestamp = /^t=(\d+),/.exec(header)?.[1];
    const mac = createHmac("sha256", secret).update(`${timestamp}.${body}`);
    assert.equal(header, `t=${timestamp},v1=${mac.digest("hex")}`);
    return headers.get(ID_HEADER);
  });
}

for (const store of stores) {
  test(`${store}: an installation of release 1 keeps its settings, its secret and its alerts`, async (t) => {
    const it = await lab(t, store, { upgrade: { from: 1, stored } });
    assert.deepEqual(
      await listed(it),
      RAISED_BEFORE.map((alert, index) => [index + 1, ...alert]),
    );
    it.inbox.answer = () => 404;
    for (let send = 0; send < SENDS; send++) {
      await it.recompute();
      await it.settled("alerts");
      it.later(12 * HOUR);
      // Clockify limits the requests of one second.
      await it.clock.advance(12 * HOUR);
    }
    const [, , , , waiting] = await it.alerts();
    assert.equal(
      waiting?.delivery,
      "blocked",
      "The tables hold a state that release 1 did not have.",
    );
    assert.ok(!(await readable(it, SECRET)), "No table shows the secret.");

    const settings = await (await it.clock.sendComponent("/settings")).text();
    for (const kept of [
      it.inbox.origin + "/alerts",
      "60, 90",
      "Europe/Berlin",
      "Status: set.",
    ])
      assert.ok(settings.includes(kept), `The settings page shows ${kept}`);

    it.inbox.answer = () => 204;
    await it.configure({
      thresholds: "60, 90",
      secret: "",
      timeZone: "Europe/Berlin",
    });
    await it.settled("alerts");
    assert.deepEqual(await listed(it), [
      ...RAISED_BEFORE.slice(0, 4).map((alert, index) => [index + 1, ...alert]),
      [5, "delivered", null, null],
    ]);
    assert.deepEqual(
      received(it, SECRET),
      Array.from({ length: SENDS + 1 }, () => alertId(5)),
      "Only the alert that waited goes out, signed with the secret of release 1.",
    );
  });

  test(`${store}: the first view of the settings after the update finds the secret of release 1`, async (t) => {
    const it = await lab(t, store, { upgrade: { from: 1, stored } });
    const settings = await (await it.clock.sendComponent("/settings")).text();
    assert.ok(settings.includes("Status: set."));
    assert.ok(!(await readable(it, SECRET)), "No table shows the secret.");
  });

  test(`${store}: the first save of the settings after the update keeps the secret of release 1`, async (t) => {
    const it = await lab(t, store, { upgrade: { from: 1, stored } });
    await it.configure({ secret: "" });
    await it.alerts();
    assert.deepEqual(received(it, SECRET), [alertId(5)]);
    assert.ok(!(await readable(it, SECRET)), "No table shows the secret.");
  });

  test(`${store}: a secret that an admin saved stays when the move of the old one was cut off`, async (t) => {
    const it = await lab(t, store, { upgrade: { from: 1, stored } });
    await it.configure({ secret: NEW_SECRET });
    // The database after a process that saved the secret and stopped before it emptied the old column.
    await it.db.run(sql("UPDATE config SET old_secret = ?", [SECRET]));
    await it.recompute();
    assert.ok(!(await readable(it, SECRET)), "The hourly run ends the move.");
    const now = Date.now();
    await it.deliver(
      "NEW_TIME_ENTRY",
      entry("00000000000000000000e001", SITE, now - 24 * HOUR, 6),
    );
    const [, , , , , raised] = await it.alerts();
    assert.deepEqual(
      [raised?.percent, raised?.delivery],
      [50, "delivered"],
      "The update still raises alerts.",
    );
    assert.deepEqual(received(it, NEW_SECRET), [alertId(5), raised?.id]);
  });
}
