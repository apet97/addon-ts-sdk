import assert from "node:assert/strict";
import { test } from "node:test";
import { csvAdapter } from "../src/lib/adapters/csv.js";
import {
  harvestAdapter,
  harvestEntries,
  startMinutes,
} from "../src/lib/adapters/harvest.js";
import { isRefusal } from "../src/lib/source.js";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const base = {
  user: { id: 1 },
  project: { id: 9 },
  billable: false,
  notes: "n",
};

test("harvest rules: rounded hours, skipped corrections, timers, today and unknown billable, demoted billable", () => {
  const { entries, skipped } = harvestEntries(
    [
      {
        ...base,
        id: 1,
        spent_date: "2026-11-30",
        hours: 1.01,
        rounded_hours: 1,
      },
      {
        ...base,
        id: 2,
        spent_date: "2026-11-30",
        hours: 0.5,
        billable: true,
        billable_rate: null,
      },
      {
        ...base,
        id: 3,
        spent_date: "2026-11-30",
        hours: 2,
        started_time: "1:30pm",
        billable: true,
        billable_rate: 120.5,
        cost_rate: 40,
      },
      { ...base, id: 4, spent_date: "2026-11-30", hours: -1 },
      { ...base, id: 5, spent_date: "2026-11-30", hours: 1, is_running: true },
      { ...base, id: 6, spent_date: "2026-12-01", hours: 1 },
      { ...base, id: 7, spent_date: "2026-11-30", hours: 1, billable: null },
      { ...base, id: 8, spent_date: "2026-11-30", hours: 1, project: null },
    ],
    "UTC",
    NOW,
  );
  assert.deepEqual(
    entries.map(
      ({ id, start, end, billable, billableRateCents, costRateCents }) => [
        id,
        start,
        end,
        billable,
        billableRateCents,
        costRateCents,
      ],
    ),
    [
      [
        "1",
        "2026-11-30T09:00:00Z",
        "2026-11-30T10:00:00Z",
        false,
        undefined,
        undefined,
      ],
      [
        "2",
        "2026-11-30T10:00:00Z",
        "2026-11-30T10:30:00Z",
        false,
        undefined,
        undefined,
      ],
      [
        "3",
        "2026-11-30T13:30:00Z",
        "2026-11-30T15:30:00Z",
        true,
        12_050,
        4_000,
      ],
    ],
  );
  assert.deepEqual(
    skipped.map(({ id, reason }) => [id, reason]),
    [
      ["4", "SKIPPED_CORRECTION"],
      ["5", "SKIPPED_RUNNING_TIMER"],
      ["6", "SKIPPED_TODAY_OR_LATER"],
      ["7", "SKIPPED_UNKNOWN_BILLABLE"],
      ["8", "SKIPPED_MISSING_INFORMATION"],
    ],
  );
});

test("harvest start times read in the chosen zone", () => {
  assert.equal(startMinutes("8:05am"), 485);
  assert.equal(startMinutes("12:00am"), 0);
  assert.equal(startMinutes("17:30"), 1_050);
  assert.equal(startMinutes("25:00"), undefined);
  const [entry] = harvestEntries(
    [
      {
        ...base,
        id: 1,
        spent_date: "2026-07-01",
        hours: 1,
        started_time: "09:00",
      },
    ],
    "Europe/Berlin",
    NOW,
  ).entries;
  assert.equal(entry?.start, "2026-07-01T07:00:00Z");
});

test("harvest rows of today are skipped by the day in the chosen zone", () => {
  // It is noon in UTC, and the next day has begun in Auckland.
  const today = { ...base, id: 1, spent_date: "2026-12-01", hours: 1 };
  const taken = (timeZone: string) =>
    harvestEntries([today], timeZone, NOW).entries.length;
  assert.equal(taken("UTC"), 0);
  assert.equal(taken("Pacific/Auckland"), 1);
});

test("harvest refuses a token it does not accept, without calling anything else", async () => {
  const seen: string[] = [];
  const adapter = harvestAdapter({
    fetch: async (path) => {
      seen.push(path);
      return new Response("{}", { status: 401 });
    },
  });
  const read = await adapter.read({
    token: "bad",
    accountId: "42",
    timeZone: "UTC",
    now: NOW,
  });
  assert.ok(isRefusal(read));
  assert.equal(read.refused, "HARVEST_AUTH");
  assert.equal(seen.length, 1);
});

test("csv: times in the zone, durations, rates, skipped rows and stable source IDs", async () => {
  const csv = [
    "person,email,project,notes,start,duration,billable,billable_rate,cost_rate",
    "Ann,ann@example.com,Site,Design,2026-11-02 09:00,1:30,yes,100,40",
    "Ann,ann@example.com,Site,Free,2026-11-02 11:00,1,yes,,",
    "Bob,,,,2026-11-02 09:00,0,no,,",
    "Bob,,,,not a time,1,no,,",
  ].join("\n");
  const read = await csvAdapter.read({ csv, timeZone: "America/New_York" });
  assert.ok(!isRefusal(read));
  assert.deepEqual(
    read.entries.map(({ start, end, billable, billableRateCents }) => [
      start,
      end,
      billable,
      billableRateCents,
    ]),
    [
      ["2026-11-02T14:00:00Z", "2026-11-02T15:30:00Z", true, 10_000],
      ["2026-11-02T16:00:00Z", "2026-11-02T17:00:00Z", false, undefined],
    ],
  );
  assert.equal(read.skipped.length, 2);
  const again = await csvAdapter.read({ csv, timeZone: "America/New_York" });
  assert.ok(!isRefusal(again));
  assert.deepEqual(
    again.entries.map((e) => e.id),
    read.entries.map((e) => e.id),
  );
  const refused = await csvAdapter.read({
    csv: "who,when\nA,B",
    timeZone: "UTC",
  });
  assert.ok(isRefusal(refused));
});

test("csv: a wall-clock time after a daylight-saving change on the same day uses that day's later offset", async () => {
  const csv = [
    "person,email,project,notes,start,duration,billable",
    // New York leaves daylight saving at 02:00 on 1 Nov 2026, so 20:00 that evening is UTC-5.
    "Ann,ann@example.com,Site,Late,2026-11-01 20:00,1,no",
  ].join("\n");
  const read = await csvAdapter.read({ csv, timeZone: "America/New_York" });
  assert.ok(!isRefusal(read));
  assert.equal(read.entries[0]?.start, "2026-11-02T01:00:00Z");
});

test("csv: a row with a time that does not exist is left out and named, and the other rows are read", async () => {
  const unreadable = "the start or the end is not a time.";
  const forward =
    "the start or the end does not exist in Europe/Belgrade, because the clocks went forward.";
  const rows: readonly (readonly [string, string, string, string])[] = [
    ["2026-02-30 09:00", "", "1", unreadable],
    ["2026-02-30T09:00:00Z", "", "1", unreadable],
    ["2026-13-01 09:00", "", "1", unreadable],
    ["2026-13-01T09:00:00Z", "", "1", unreadable],
    ["2026-11-02 09:75", "", "1", unreadable],
    ["2026-11-02 25:00", "", "1", unreadable],
    ["2026-11-02T09:00:00+99:99", "", "1", unreadable],
    ["2026-11-02 09:00", "2026-11-31 10:00", "", unreadable],
    ["2026-03-29 02:30", "", "1", forward],
    ["2026-03-29 01:30", "2026-03-29 02:30", "", forward],
    ["2026-11-02 09:00", "", "99999999999", "the duration is too long."],
  ];
  const read = await csvAdapter.read({
    csv: [
      "person,start,end,duration",
      "Ann,2026-11-02 08:00,,1",
      ...rows.map(([start, end, length]) => `Ann,${start},${end},${length}`),
      "Ann,2026-11-03 08:00,,1",
    ].join("\n"),
    timeZone: "Europe/Belgrade",
  });
  assert.ok(!isRefusal(read));
  assert.deepEqual(
    read.entries.map(({ start }) => start),
    ["2026-11-02T07:00:00Z", "2026-11-03T07:00:00Z"],
  );
  assert.deepEqual(
    read.skipped.map(({ reason }) => reason),
    rows.map(([, , , reason], index) => `Row ${index + 3}: ${reason}`),
  );
});

test("harvest: a date that does not exist is left out, and a start that the clocks skip comes an hour later", () => {
  const { entries, skipped } = harvestEntries(
    [
      { ...base, id: 1, spent_date: "2026-02-30", hours: 1 },
      {
        ...base,
        id: 2,
        spent_date: "2026-03-08",
        hours: 2,
        started_time: "2:30am",
      },
    ],
    "America/New_York",
    NOW,
  );
  assert.deepEqual(
    skipped.map(({ id, reason }) => [id, reason]),
    [["1", "SKIPPED_MISSING_INFORMATION"]],
  );
  // 03:30 in New York, for the same two hours.
  assert.deepEqual(
    entries.map(({ start, end }) => [start, end]),
    [["2026-03-08T07:30:00Z", "2026-03-08T09:30:00Z"]],
  );
});
