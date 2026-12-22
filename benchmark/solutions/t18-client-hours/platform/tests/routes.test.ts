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

// The emulator's own records: a project of the client "Mock Client" and a project without a client.
const JOINED = "000000000000000000000a01";
const PUBLIC = "000000000000000000000a03";
const MOCK_CLIENT = "000000000000000000000d01";
const NORTHWIND = "5eedc1000000000000000001";
const WEBSITE = "5eedf0000000000000000001";

test("GET /api/client-hours", async (t) => {
  const twin = await startTwin(t, {
    seed: {
      clients: [{ id: NORTHWIND, name: "Northwind" }],
      projects: [
        { id: WEBSITE, name: "Website", clientId: NORTHWIND, billable: true },
      ],
      entries: [
        entry("2026-11-02T09:00:00Z", 3, { projectId: WEBSITE }),
        entry("2026-11-03T09:00:00Z", 1, {
          userId: OTHER,
          projectId: WEBSITE,
        }),
        entry("2026-11-04T09:00:00Z", 2, { projectId: JOINED }),
        entry("2026-11-05T09:00:00Z", 1.25, { projectId: PUBLIC }),
        entry("2026-11-06T09:00:00Z", 0.5),
        entry("2026-12-06T09:00:00Z", 9, { projectId: WEBSITE }),
      ],
    },
  });
  const november = "/api/client-hours?start=2026-11-01&end=2026-11-30";
  const { status, body } = await twin.call(november);
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body, {
    clients: [
      { clientId: NORTHWIND, clientName: "Northwind", hours: 4 },
      { clientId: MOCK_CLIENT, clientName: "Mock Client", hours: 2 },
      { clientId: null, clientName: "No client", hours: 1.75 },
    ],
  });
  // A range without entries lists no client.
  assert.deepEqual(
    (await twin.call("/api/client-hours?start=2026-10-01&end=2026-10-31")).body,
    { clients: [] },
  );
  assert.equal((await twin.call(november, { role: "member" })).status, 403);
  assert.equal((await twin.anonymous(november)).status, 401);
});

// Clockify reads the bounds of an entry list on the clock of the user who installed the add-on.
test("the dates are days in UTC, also when the add-on is installed from New York, and a running timer does not count", async (t) => {
  const twin = await startTwin(t, {
    timeZone: "America/New_York",
    seed: {
      entries: [
        entry("2026-11-01T23:59:00Z", 16), // the day before
        entry("2026-11-02T00:00:00Z", 2), // the first instant. New York: Nov 1, 19:00
        entry("2026-11-03T23:59:00Z", 4, { projectId: JOINED }), // the last minute
        entry("2026-11-04T00:00:00Z", 8), // the next day. New York: Nov 3, 19:00
        {
          ...entry("2026-11-03T09:00:00Z", 1), // a running timer
          timeInterval: {
            start: "2026-11-03T09:00:00Z",
            end: null,
            duration: null,
          },
        },
      ],
    },
  });
  const { body } = await twin.call(
    "/api/client-hours?start=2026-11-02&end=2026-11-03",
  );
  assert.deepEqual(body, {
    clients: [
      { clientId: MOCK_CLIENT, clientName: "Mock Client", hours: 4 },
      { clientId: null, clientName: "No client", hours: 2 },
    ],
  });
});
