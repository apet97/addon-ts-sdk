import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

// The emulator's owner installs the add-on and is the viewer.
const OWNER = "000000000000000000000002";
// A project the emulator already has, and its client.
const JOINED = "000000000000000000000a01";
const MOCK_CLIENT = "000000000000000000000d01";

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
test("page /preview", async (t) => {
  const twin = await startTwin(t);
  // Make the records that the page shows first, as a workspace user, for example:
  //   await twin.user("POST", "/time-entries", {start, end, description:"Example"});
  const page = await twin.clock.sendComponent("/preview");
  assert.equal(page.status, 200);
  // Then check what a person reads there, for example:
  //   assert.match(await page.text(), /Example/);
  // and what another person gets: sendComponent(path, {role:"member"}).
  assert.equal(
    (await twin.clock.sendComponent("/preview", { role: "member" })).status,
    403,
  );
});

test("the dates are days in the time zone of the account manager, and a running timer is not billed", async (t) => {
  // Tokyo is UTC+9 all year.
  const work = { projectId: JOINED, billable: true, rate: 10000 };
  const twin = await startTwin(t, {
    timeZone: "Asia/Tokyo",
    seed: {
      entries: [
        entry("2026-11-09T14:59:00Z", 4, work), // Tokyo: Nov 9, 23:59
        entry("2026-11-09T15:00:00Z", 31 / 60, work), // Nov 10, the first instant. Billed: 45 minutes
        entry("2026-11-10T14:59:00Z", 0.5, work), // Nov 10, 23:59. Billed: 30 minutes
        entry("2026-11-10T15:00:00Z", 8, work), // Nov 11, the first instant
        {
          ...entry("2026-11-10T09:00:00Z", 1, work), // a running timer
          timeInterval: {
            start: "2026-11-10T09:00:00Z",
            end: null,
            duration: null,
          },
        },
        entry("2026-11-10T03:00:00Z", 2, { ...work, billable: false }),
      ],
    },
  });
  const { status, body } = await twin.call(
    `/api/invoice-preview?clientId=${MOCK_CLIENT}&from=2026-11-10&to=2026-11-10`,
  );
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body, {
    currency: "USD",
    lines: [
      {
        projectId: JOINED,
        projectName: "Joined Project",
        hours: 1.25,
        amount: 125,
      },
    ],
    total: 125,
  });
});

test("GET /api/invoice-preview refuses a member and a stranger", async (t) => {
  const twin = await startTwin(t);
  assert.equal(
    (
      await twin.call(
        "/api/invoice-preview?clientId=example&from=2026-12-16&to=2026-12-16",
        { role: "member" },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await twin.anonymous(
        "/api/invoice-preview?clientId=example&from=2026-12-16&to=2026-12-16",
      )
    ).status,
    401,
  );
});
