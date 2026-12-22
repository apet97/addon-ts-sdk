import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { emulatorSettings } from "@apet97/clockify115-testkit/emulator";
import { member, OWNER, project } from "./lab.js";
import { startTwin } from "./twin.js";

// Written from README.md alone, before the handlers were read. Every expected value is worked out
// by hand from the seeds below; no value comes from the add-on's code.

type Twin = Awaited<ReturnType<typeof startTwin>>;
type Options = NonNullable<Parameters<typeof startTwin>[1]>;
type Viewer = NonNullable<Parameters<Twin["call"]>[1]>;
interface Finding {
  cause: string;
  explanation: string;
  evidence: string[];
}

const NOW = "2026-11-04T12:00:00Z";
const MIRA = "0000000000000000000000e1";
const BO = "0000000000000000000000e2";
const ANA = "0000000000000000000000e3";
const WEBSITE = "000000000000000000000b01";
const APP = "000000000000000000000b02";
const mira = member(MIRA, "Mira Vale", "America/New_York");
const bo = member(BO, "Bo Lind", "Asia/Tokyo");
const ana = member(ANA, "Ana Admin", "America/Los_Angeles");
const usd = (amount: number) => ({ amount, currency: "USD" });
const eur = (amount: number) => ({ amount, currency: "EUR" });

/** A seeded entry whose ID ends in the given number. */
function entry(
  number: number,
  userId: string,
  start: string,
  end: string | null,
  fields: Record<string, unknown> = {},
) {
  return {
    id: entryId(number),
    userId,
    description: `Entry ${number}`,
    timeInterval: { start, end },
    ...fields,
  };
}
const entryId = (number: number) => String(number).padStart(24, "0");
const cites = (number: number) => `entry:${entryId(number)}`;
const priced = (
  projectId: string,
  hourlyRate: { amount: number; currency: string },
) => ({ projectId, billable: true, hourlyRate });

const start = (t: TestContext, options: Options) =>
  startTwin(t, { now: NOW, ...options });

/** Ask from the sidebar; an empty member is the person who asks. */
async function send(
  twin: Twin,
  symptom: string,
  who: { email: string } | undefined,
  from: string,
  to = from,
  viewer: Viewer = {},
) {
  // The twin's clock stands still, and with it the requests of its rate-limit window.
  await twin.clock.advance(2000);
  return twin.call("/actions/diagnose", {
    ...viewer,
    method: "POST",
    body: { symptom, member: who?.email ?? "", from, to },
  });
}

async function ask(...question: Parameters<typeof send>) {
  const { status, body } = await send(...question);
  assert.equal(status, 200, JSON.stringify(body));
  const findings = body.diagnosis.findings as Finding[];
  return {
    message: body.message as string,
    causes: findings.map((finding) => finding.cause),
    finding(cause: string): Finding {
      const found = findings.find((finding) => finding.cause === cause);
      assert.ok(found, `${cause} is missing from: ${body.message}`);
      return found;
    },
  };
}

const entriesOf = (finding: Finding) =>
  finding.evidence.filter((id) => id.startsWith("entry:")).sort();

async function page(twin: Twin, viewer: Viewer = {}) {
  const response = await twin.clock.sendComponent("/components/doctor", viewer);
  return (await response.text()).replace(/\s+/g, " ");
}

test("after an admin raises a project's rate, only the time recorded on it at the old rate is named, at both amounts", async (t) => {
  const twin = await start(t, {
    seed: {
      users: [mira, bo],
      projects: [
        project(WEBSITE, "Website", usd(5000), [
          { userId: MIRA, hourlyRate: null },
          { userId: BO, hourlyRate: usd(9500) },
        ]),
        project(APP, "App", usd(6000), [
          { userId: MIRA, hourlyRate: null },
          { userId: BO, hourlyRate: null },
        ]),
      ],
      entries: [
        // Mira: 3 h + 30 min on Website at 50, 2 h on App at 60. Bo has an own rate on Website.
        entry(
          1,
          MIRA,
          "2026-10-27T14:00:00Z",
          "2026-10-27T17:00:00Z",
          priced(WEBSITE, usd(5000)),
        ),
        entry(
          2,
          MIRA,
          "2026-10-28T14:00:00Z",
          "2026-10-28T14:30:00Z",
          priced(WEBSITE, usd(5000)),
        ),
        entry(
          3,
          MIRA,
          "2026-10-28T15:00:00Z",
          "2026-10-28T17:00:00Z",
          priced(APP, usd(6000)),
        ),
        entry(
          4,
          BO,
          "2026-10-28T01:00:00Z",
          "2026-10-28T03:00:00Z",
          priced(WEBSITE, usd(9500)),
        ),
      ],
    },
  });
  const about = (who: { email: string }) =>
    ask(twin, "Wrong amounts", who, "2026-10-26", "2026-10-30");
  assert.deepEqual((await about(mira)).causes, []);

  const raised = await twin.user("PUT", `/projects/${WEBSITE}`, {
    name: "Website",
    hourlyRate: { amount: 8000 },
  });
  assert.equal(raised.status, 200, JSON.stringify(raised.body));

  const answer = await about(mira);
  assert.deepEqual(answer.causes, ["rate-change"]);
  const change = answer.finding("rate-change");
  assert.deepEqual(entriesOf(change), [cites(1), cites(2)]);
  // 3.5 h: 175.00 at 50.00, 280.00 at 80.00.
  assert.match(change.explanation, /\b175\.00 USD\b.*\b280\.00 USD\b/);
  assert.deepEqual((await about(bo)).causes, []);
});

test("amounts in two currencies are named side by side and never added", async (t) => {
  const twin = await start(t, {
    seed: {
      users: [mira],
      projects: [
        project(WEBSITE, "Website", eur(8000), []),
        project(APP, "App", usd(6000), []),
      ],
      entries: [
        entry(
          1,
          MIRA,
          "2026-10-28T14:00:00Z",
          "2026-10-28T17:00:00Z",
          priced(WEBSITE, eur(5000)),
        ),
        entry(
          2,
          MIRA,
          "2026-10-28T18:00:00Z",
          "2026-10-28T20:00:00Z",
          priced(APP, usd(4000)),
        ),
      ],
    },
  });
  const { message } = await ask(twin, "Wrong amounts", mira, "2026-10-28");
  // 3 h at 50 and 80 EUR, 2 h at 40 and 60 USD.
  for (const amount of ["150.00 EUR", "240.00 EUR", "80.00 USD", "120.00 USD"])
    assert.ok(message.includes(amount), `${amount} is missing: ${message}`);
  assert.doesNotMatch(message, /\b(230|360)\.00\b/);
});

test("billable time is named as without a rate when Clockify records its rate as 0 because no rate is set", async (t) => {
  const twin = await start(t, {});
  const created = await twin.user("POST", "/time-entries", {
    start: "2026-11-02T09:00:00Z",
    end: "2026-11-02T11:00:00Z",
    description: "Unpriced",
    billable: true,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  // Clockify reads such an entry back with 0, not with null.
  const list = await twin.user("GET", `/user/${OWNER}/time-entries`);
  const stored = list.body.find(
    (row: { id: string }) => row.id === created.body.id,
  );
  assert.deepEqual(stored.hourlyRate, usd(0));

  const answer = await ask(twin, "Wrong amounts", undefined, "2026-11-02");
  assert.deepEqual(answer.causes, ["no-rate"]);
  assert.deepEqual(entriesOf(answer.finding("no-rate")), [
    `entry:${created.body.id}`,
  ]);
});

test("an entry across midnight at the end of a month and week belongs whole to the member's day it started", async (t) => {
  const twin = await start(t, {
    timeZone: "Europe/Belgrade",
    seed: {
      users: [mira, bo],
      entries: [
        // Saturday 31 October 23:00 to Sunday 1 November 01:00 in New York.
        entry(1, MIRA, "2026-11-01T03:00:00Z", "2026-11-01T05:00:00Z", {
          billable: false,
        }),
        // Sunday 1 November 00:00 to 01:00 in Tokyo, 31 October in UTC.
        entry(2, BO, "2026-10-31T15:00:00Z", "2026-10-31T16:00:00Z", {
          billable: false,
        }),
      ],
    },
  });
  const october = ["2026-10-01", "2026-10-31"] as const;
  const november = ["2026-11-01", "2026-11-30"] as const;
  const about = (who: { email: string }, days: readonly [string, string]) =>
    ask(twin, "Wrong amounts", who, ...days);

  const mirasOctober = (await about(mira, october)).finding("not-billable");
  assert.deepEqual(entriesOf(mirasOctober), [cites(1)]);
  assert.match(mirasOctober.explanation, /1 entry \(2 h 00 min\)/);
  assert.deepEqual((await about(mira, november)).causes, []);

  assert.deepEqual((await about(bo, october)).causes, []);
  const bosNovember = (await about(bo, november)).finding("not-billable");
  assert.deepEqual(entriesOf(bosNovember), [cites(2)]);
  assert.match(bosNovember.explanation, /1 entry \(1 h 00 min\)/);
});

test("the other day is worked out in the zone of the admin who asks, and each admin keeps an own latest diagnosis", async (t) => {
  const twin = await start(t, {
    timeZone: "Europe/Belgrade",
    seed: {
      users: [mira, bo, ana],
      // 1 November 10:00 in Tokyo is 02:00 the same day in Belgrade, but 31 October 18:00 in Los Angeles.
      entries: [entry(1, BO, "2026-11-01T01:00:00Z", "2026-11-01T02:00:00Z")],
    },
  });
  const asAna: Viewer = { role: "admin", user: ANA };
  const own = await ask(twin, "Missing entries", bo, "2026-11-01");
  assert.deepEqual(own.causes, []);
  assert.doesNotMatch(await page(twin, asAna), /Latest diagnosis: Bo Lind/);

  const other = await ask(
    twin,
    "Missing entries",
    bo,
    "2026-11-01",
    "2026-11-01",
    asAna,
  );
  assert.deepEqual(other.causes, ["time-zone-day"]);
  const { explanation, evidence } = other.finding("time-zone-day");
  assert.match(explanation, /America\/Los_Angeles/);
  assert.match(explanation, /1 Nov 2026 in Asia\/Tokyo.*31 Oct 2026/);
  assert.ok(evidence.includes(cites(1)));

  await ask(twin, "Missing entries", mira, "2026-10-20", "2026-10-21", asAna);
  assert.match(await page(twin), /Latest diagnosis: Bo Lind/);
  assert.match(await page(twin, asAna), /Latest diagnosis: Mira Vale/);
});

test("work during a clock change is explained with the hours that passed, only to a member whose clocks changed", async (t) => {
  const fall = ["2026-11-01T05:30:00Z", "2026-11-01T08:30:00Z"] as const;
  const spring = ["2026-03-08T06:30:00Z", "2026-03-08T07:30:00Z"] as const;
  const twin = await start(t, {
    seed: {
      users: [mira, bo],
      entries: [
        entry(1, MIRA, ...fall),
        entry(2, BO, ...fall),
        entry(3, MIRA, ...spring),
      ],
    },
  });
  const about = (who: { email: string }, day: string) =>
    ask(twin, "Time-zone surprise", who, day);

  // 01:30 to 03:30 on the clock: 3 h passed when it went back, 1 h when it went forward.
  const back = (await about(mira, "2026-11-01")).finding("dst-shift");
  assert.deepEqual(entriesOf(back), [cites(1)]);
  assert.match(back.explanation, /01:30 to 03:30.*3 h 00 min.*2 h 00 min/);
  const forward = (await about(mira, "2026-03-08")).finding("dst-shift");
  assert.deepEqual(entriesOf(forward), [cites(3)]);
  assert.match(forward.explanation, /01:30 to 03:30.*1 h 00 min.*2 h 00 min/);
  assert.ok(
    !(await about(bo, "2026-11-01")).causes.includes("dst-shift"),
    "Tokyo has no clock change",
  );
});

test("a running timer is named as a missing entry and adds no time or money", async (t) => {
  const twin = await start(t, {
    seed: {
      users: [mira],
      projects: [project(APP, "App", usd(6000), [])],
      entries: [
        entry(
          1,
          MIRA,
          "2026-11-04T14:00:00Z",
          "2026-11-04T16:00:00Z",
          priced(APP, usd(3000)),
        ),
        entry(2, MIRA, "2026-11-04T17:00:00Z", null, priced(APP, usd(3000))),
      ],
    },
  });
  const missing = await ask(twin, "Missing entries", mira, "2026-11-04");
  assert.deepEqual(missing.causes, ["running-entry"]);
  const timer = missing.finding("running-entry");
  assert.deepEqual(entriesOf(timer), [cites(2)]);
  assert.match(timer.explanation, /4 Nov 2026, 12:00/);

  const amounts = await ask(twin, "Wrong amounts", mira, "2026-11-04");
  const change = amounts.finding("rate-change");
  assert.deepEqual(entriesOf(change), [cites(1)]);
  // Only the 2 finished hours: 60.00 recorded, 120.00 at the current rate.
  assert.match(change.explanation, /\b60\.00 USD\b.*\b120\.00 USD\b/);
});

test("an edited entry is explained as it is now, and a deleted one is gone from the next answer", async (t) => {
  const twin = await start(t, {});
  const entries = [];
  for (const hour of ["09", "14"]) {
    const created = await twin.user("POST", "/time-entries", {
      start: `2026-11-02T${hour}:00:00Z`,
      end: `2026-11-02T${hour}:30:00Z`,
      description: `At ${hour}`,
      billable: false,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    entries.push(created.body.id as string);
  }
  const [edited, deleted] = entries;
  const amounts = async () =>
    (await ask(twin, "Wrong amounts", undefined, "2026-11-02")).finding(
      "not-billable",
    );
  assert.match((await amounts()).explanation, /2 entries \(1 h 00 min\)/);

  const saved = await twin.user("PUT", `/time-entries/${edited}`, {
    start: "2026-11-02T09:00:00Z",
    end: "2026-11-02T11:15:00Z",
    description: "At 09",
    billable: false,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.match((await amounts()).explanation, /2 entries \(2 h 45 min\)/);

  const remove = async (id: string | undefined) => {
    const { status } = await twin.user("DELETE", `/time-entries/${id}`);
    assert.equal(status, 204);
  };
  await remove(deleted);
  const left = await amounts();
  assert.match(left.explanation, /1 entry \(2 h 15 min\)/);
  assert.deepEqual(entriesOf(left), [`entry:${edited}`]);

  await remove(edited);
  const none = await ask(twin, "Missing entries", undefined, "2026-11-02");
  assert.deepEqual(none.causes, ["no-entries"]);
});

test("rounding is worked out entry by entry with the workspace's own rule, and names only the entries it moves", async (t) => {
  const rules = [
    // 1 h 07 and 1 h 08: up gives 1:15 + 1:15, down 1:00 + 1:00.
    { round: "Round up to", minutes: "15", shown: "2 h 30 min" },
    { round: "Round down to", minutes: "15", shown: "2 h 00 min" },
    // Nearest 10 gives 1:10 + 1:10.
    { round: "Round to nearest", minutes: "10", shown: "2 h 20 min" },
  ];
  for (const { shown, ...round } of rules) {
    const twin = await start(t, {
      settings: { ...emulatorSettings(), round },
      seed: {
        users: [mira],
        entries: [
          entry(1, MIRA, "2026-10-27T14:00:00Z", "2026-10-27T15:07:00Z"),
          entry(2, MIRA, "2026-10-28T14:00:00Z", "2026-10-28T15:08:00Z"),
          entry(3, MIRA, "2026-10-28T16:00:00Z", "2026-10-28T17:00:00Z"),
        ],
      },
    });
    const finding = (
      await ask(twin, "Rounding surprise", mira, "2026-10-26", "2026-10-30")
    ).finding("rounding");
    assert.deepEqual(entriesOf(finding), [cites(1), cites(2)]);
    assert.match(
      finding.explanation,
      new RegExp(`2 entries that took 2 h 15 min show as ${shown}`),
    );
  }
});

test("only an owner or admin gets an answer", async (t) => {
  const twin = await start(t, {
    seed: {
      users: [mira, ana],
      entries: [entry(1, MIRA, "2026-10-28T14:00:00Z", "2026-10-28T15:00:00Z")],
    },
  });
  const as = (viewer: Viewer) =>
    send(twin, "Wrong amounts", mira, "2026-10-28", "2026-10-28", viewer);
  const requests = twin.clock.requests.length;
  for (const role of ["member", "team_manager", "project_manager"] as const) {
    const refused = await as({ role, user: MIRA });
    assert.equal(refused.status, 403, role);
    assert.ok(!JSON.stringify(refused.body ?? "").includes("Entry 1"));
  }
  const stranger = await twin.anonymous("/actions/diagnose", {
    method: "POST",
  });
  assert.equal(stranger.status, 401);
  assert.equal(twin.clock.requests.length, requests, "Clockify was read");
  assert.equal((await as({ role: "admin", user: ANA })).status, 200);
});

test("when a page of entries is empty or cut short, or a read fails, the doctor says so and concludes nothing from missing records", async (t) => {
  const hour = 3_600_000;
  const first = Date.parse("2026-10-05T10:00:00Z");
  const iso = (at: number) => new Date(at).toISOString().replace(".000", "");
  const twin = await start(t, {
    seed: {
      users: [mira],
      // More than one page of entries, one after another.
      entries: Array.from({ length: 450 }, (_, index) =>
        entry(
          index + 1,
          MIRA,
          iso(first + index * hour),
          iso(first + (index + 1) * hour),
          { billable: false },
        ),
      ),
    },
  });
  const about = (symptom: string) =>
    send(twin, symptom, mira, "2026-10-05", "2026-10-31");
  const operation = "timeEntries.listForUser";
  const complete = await about("Wrong amounts");
  assert.match(complete.body.message, /450 entries \(450 h 00 min\)/);
  assert.doesNotMatch(complete.body.message, /Not checked/);

  twin.clock.inject({
    kind: "server-error",
    remaining: 20,
    caller: "addon",
    operation,
  });
  const failed = await about("Missing entries");
  assert.ok(failed.status >= 500, `answered ${failed.status}`);
  assert.match(await page(twin), /450 entries \(450 h 00 min\)/);
  twin.clock.clearFaults();

  // An empty first page, a first page without half of its rows, and the first page sent again as the second.
  for (const [kind, page] of [
    ["skip-page", 1],
    ["partial-page", 1],
    ["repeat-page", 2],
  ] as const) {
    twin.clock.inject({
      kind,
      page,
      remaining: 1,
      caller: "addon",
      operation,
    });
    const { status, body } = await about("Anything unexpected");
    assert.equal(status, 200, kind);
    assert.match(body.message, /Not checked: .*entries/, kind);
    assert.doesNotMatch(body.message, /has no entries for this period/);
    twin.clock.clearFaults();
  }

  // An incomplete member list does not show that Mira is no member.
  twin.clock.inject({
    kind: "skip-page",
    page: 1,
    remaining: 2,
    caller: "addon",
    operation: "users.list",
  });
  const unread = await about("Missing entries");
  assert.equal(unread.status, 400);
  assert.match(unread.body.errors.member, /incomplete/);
});

test("the doctor changes nothing in Clockify, looks at no more than 31 days, and leaves no data after uninstall", async (t) => {
  const twin = await start(t, {
    seed: {
      users: [mira],
      entries: [entry(1, MIRA, "2026-10-31T14:00:00Z", "2026-10-31T15:07:00Z")],
    },
  });
  const requests = twin.clock.requests.length;
  // 31 days with a clock change on the last one, then one day more.
  const allowed = ["2026-10-02", "2026-11-01"] as const;
  for (const symptom of [
    "Anything unexpected",
    "Wrong amounts",
    "Missing entries",
    "Rounding surprise",
    "Time-zone surprise",
  ])
    await ask(twin, symptom, mira, ...allowed);
  const wide = await send(
    twin,
    "Wrong amounts",
    mira,
    "2026-10-01",
    "2026-11-01",
  );
  assert.equal(wide.status, 400);
  assert.match(wide.body.errors.to, /31 days/);

  const made = twin.clock.requests.slice(requests);
  assert.ok(made.length > 0);
  assert.deepEqual([...new Set(made.map(({ method }) => method))], ["GET"]);

  const installation = {
    workspaceId: twin.clock.workspaceId,
    addonId: twin.clock.addonId,
  };
  const kept = await twin.server.addon.residualData(installation);
  assert.notDeepEqual(kept, {});
  assert.ok((await twin.clock.sendLifecycle("DELETED")).ok);
  assert.deepEqual(await twin.server.addon.residualData(installation), {});
});
