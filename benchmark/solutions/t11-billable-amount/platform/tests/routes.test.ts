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

// Each test starts the add-on against the local Clockify emulator and opens a page or calls a view or
// action the way Clockify does, with a signed token. Run them with npm test. A failing handler prints a
// [clockify-addon] line with the cause.
test("page /billing", async (t) => {
  const twin = await startTwin(t);
  // Make the records that the page shows first, as a workspace user, for example:
  //   await twin.user("POST", "/time-entries", {start, end, description:"Example"});
  const page = await twin.clock.sendComponent("/billing");
  assert.equal(page.status, 200);
  // Then check what a person reads there, for example:
  //   assert.match(await page.text(), /Example/);
  // and what another person gets: sendComponent(path, {role:"member"}).
  assert.equal(
    (await twin.clock.sendComponent("/billing", { role: "member" })).status,
    403,
  );
});

// Clockify reads the bounds of an entry list on the clock of the user who installed the add-on.
test("the dates are days in UTC, also when the add-on is installed from New York, and a running timer does not count", async (t) => {
  const work = { billable: true, rate: 10000 };
  const twin = await startTwin(t, {
    timeZone: "America/New_York",
    seed: {
      entries: [
        entry("2026-11-01T23:59:00Z", 16, work), // the day before
        entry("2026-11-02T00:00:00Z", 2, work), // the first instant. New York: Nov 1, 19:00
        entry("2026-11-03T23:59:00Z", 4, work), // the last minute
        entry("2026-11-04T00:00:00Z", 8, work), // the next day. New York: Nov 3, 19:00
        {
          ...entry("2026-11-03T09:00:00Z", 1, work), // a running timer
          timeInterval: {
            start: "2026-11-03T09:00:00Z",
            end: null,
            duration: null,
          },
        },
      ],
    },
  });
  const { status, body } = await twin.call(
    "/api/billable-amount?start=2026-11-02&end=2026-11-03",
  );
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body, { currency: "USD", amount: 600 });
});

test("GET /api/billable-amount counts everyone's billable entries and refuses a member and a stranger", async (t) => {
  const twin = await startTwin(t, {
    seed: {
      entries: [
        entry("2026-11-02T09:00:00Z", 1, { billable: true, rate: 10000 }),
        entry("2026-11-02T09:00:00Z", 1.5, {
          userId: OTHER,
          billable: true,
          rate: 5000,
        }),
        entry("2026-11-02T12:00:00Z", 2, { rate: 10000 }), // not billable
        entry("2026-11-02T15:00:00Z", 2, { billable: true }), // without a rate
      ],
    },
  });
  const { body } = await twin.call(
    "/api/billable-amount?start=2026-11-02&end=2026-11-02",
  );
  assert.deepEqual(body, { currency: "USD", amount: 175 });
  assert.equal(
    (
      await twin.call("/api/billable-amount?start=2026-12-16&end=2026-12-16", {
        role: "member",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await twin.anonymous(
        "/api/billable-amount?start=2026-12-16&end=2026-12-16",
      )
    ).status,
    401,
  );
});
