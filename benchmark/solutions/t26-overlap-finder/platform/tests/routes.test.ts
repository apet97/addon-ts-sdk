import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

// The emulator's two seeded users. The owner installs the add-on and is the viewer.
const OWNER = "000000000000000000000002";
const OTHER = "0000000000000000000000b2";

let serial = 0;
/** A finished entry to seed the emulator with. Rates are in minor units. */
function entry(
  start: string,
  hours: number,
  more: {
    userId?: string;
    description?: string;
    projectId?: string;
    billable?: boolean;
    rate?: number;
    cost?: number;
    currency?: string;
  } = {},
) {
  const { rate, cost, currency = "USD", ...fields } = more;
  const end = new Date(Date.parse(start) + hours * 3_600_000)
    .toISOString()
    .replace(".000Z", "Z");
  return {
    id: "5eed" + String(++serial).padStart(20, "0"),
    userId: OWNER,
    projectId: null,
    billable: false,
    description: "",
    tagIds: [],
    ...(rate !== undefined && { hourlyRate: { amount: rate, currency } }),
    ...(cost !== undefined && { costRate: { amount: cost, currency } }),
    timeInterval: { start, end, duration: `PT${hours * 3600}S` },
    ...fields,
  };
}

/** The cells of each row of the page's table. */
const rows = (html: string) =>
  [...html.matchAll(/<tr>(.*?)<\/tr>/gs)]
    .slice(1)
    .map(([, row]) =>
      [...row!.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/gs)].map(([, cell]) =>
        cell!.replace(/\s+/g, " "),
      ),
    );

// Each test starts the add-on against the local Clockify emulator and opens a page or calls a view or
// action the way Clockify does, with a signed token. Run them with npm test. A failing handler prints a
// [clockify-addon] line with the cause.
test("the page shows an admin everyone's overlaps of this week, and a member only their own", async (t) => {
  // Tokyo is UTC+9 all year. There it is 1:00 on Monday, November 9, and the week has begun. In UTC it is still Sunday.
  const twin = await startTwin(t, {
    timeZone: "Asia/Tokyo",
    now: "2026-11-08T16:00:00Z",
    seed: {
      entries: [
        entry("2026-11-08T14:00:00Z", 2, { description: "Sunday" }),
        entry("2026-11-08T15:00:00Z", 1, { description: "Design" }),
        entry("2026-11-08T15:30:00Z", 1),
        entry("2026-11-10T01:00:00Z", 2, {
          userId: OTHER,
          description: "Call",
        }),
        entry("2026-11-10T02:00:00Z", 0.5, { userId: OTHER }),
        entry("2026-11-15T14:59:00Z", 1, { description: "Late" }),
        entry("2026-11-15T15:00:00Z", 1, { description: "Next week" }),
        entry("2026-11-15T15:30:00Z", 1),
      ],
    },
  });
  const open = async (
    path: string,
    viewer?: { user: string; role: "member" },
  ) => {
    const page = await twin.clock.sendComponent(path, viewer);
    assert.equal(page.status, 200);
    return rows(await page.text());
  };
  assert.deepEqual(await open("/overlaps"), [
    [
      "Mock User",
      "Design<br />9 Nov 2026, 00:00–01:00",
      "No description<br />9 Nov 2026, 00:30–01:30",
      "30",
    ],
    [
      "Other User",
      "Call<br />10 Nov 2026, 10:00–12:00",
      "No description<br />10 Nov 2026, 11:00–11:30",
      "30",
    ],
  ]);
  // The profile of the member has the time zone UTC, where this week is the next one.
  assert.deepEqual(
    await open("/overlaps?from=2026-11-09&to=2026-11-15", {
      user: OTHER,
      role: "member",
    }),
    [
      [
        "Call<br />10 Nov 2026, 01:00–03:00",
        "No description<br />10 Nov 2026, 02:00–02:30",
        "30",
      ],
    ],
  );
  assert.deepEqual(await open("/overlaps?from=2026-11-16&to=2026-11-16"), [
    [
      "Mock User",
      "Next week<br />16 Nov 2026, 00:00–01:00",
      "No description<br />16 Nov 2026, 00:30–01:30",
      "30",
    ],
  ]);
  const wrong = "/overlaps?from=2026-11-10&to=2026-11-09";
  assert.equal((await twin.clock.sendComponent(wrong)).status, 400);
});

test("the dates are days in the time zone of the viewer, and a running timer overlaps nothing yet", async (t) => {
  // Tokyo is UTC+9 all year.
  const first = entry("2026-11-09T15:00:00Z", 1); // Tokyo: Nov 10, the first instant
  const second = entry("2026-11-09T15:30:00Z", 1);
  const twin = await startTwin(t, {
    timeZone: "Asia/Tokyo",
    seed: {
      entries: [
        entry("2026-11-09T14:30:00Z", 1), // Nov 9, 23:30. It overlaps the first one.
        first,
        second,
        {
          ...entry("2026-11-09T16:00:00Z", 1), // a running timer
          timeInterval: {
            start: "2026-11-09T16:00:00Z",
            end: null,
            duration: null,
          },
        },
        entry("2026-11-10T14:59:00Z", 1), // Nov 10, 23:59. It overlaps the next one.
        entry("2026-11-10T15:00:00Z", 1), // Nov 11, the first instant
      ],
    },
  });
  const overlaps = "/api/overlaps?from=2026-11-10&to=2026-11-10";
  const { status, body } = await twin.call(overlaps);
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body, {
    overlaps: [{ userId: OWNER, entryIds: [first.id, second.id], minutes: 30 }],
  });
  // A member sees only their own.
  const member = { user: OTHER, role: "member" } as const;
  assert.deepEqual((await twin.call(overlaps, member)).body, { overlaps: [] });
});

test("GET /api/overlaps refuses a stranger", async (t) => {
  const twin = await startTwin(t);
  assert.equal(
    (await twin.anonymous("/api/overlaps?from=2026-12-16&to=2026-12-16"))
      .status,
    401,
  );
});
