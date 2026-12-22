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

const JOINED = "000000000000000000000a01"; // a project the emulator already has
const NORTHWIND = "5eedc1000000000000000001";
const WEBSITE = "5eedf0000000000000000001";

test("GET /api/budget", async (t) => {
  const pounds = { currency: "GBP", billable: true };
  const twin = await startTwin(t, {
    currency: "GBP",
    seed: {
      clients: [{ id: NORTHWIND, name: "Northwind" }],
      projects: [
        { id: WEBSITE, name: "Website", clientId: NORTHWIND, billable: true },
      ],
      entries: [
        entry("2026-10-02T08:00:00Z", 10, {
          ...pounds,
          projectId: WEBSITE,
          rate: 7500,
        }),
        entry("2026-11-03T09:00:00Z", 2, {
          ...pounds,
          userId: OTHER,
          projectId: WEBSITE,
          rate: 10000,
        }),
        entry("2026-11-04T09:00:00Z", 5, {
          ...pounds,
          billable: false,
          projectId: WEBSITE,
          rate: 7500,
        }),
        entry("2026-11-05T09:00:00Z", 3, {
          ...pounds,
          projectId: JOINED,
          rate: 5000,
        }),
      ],
    },
  });
  const budget = (projectId: string, amount: number) =>
    twin.call(`/api/budget?projectId=${projectId}&budget=${amount}`);

  const under = await budget(WEBSITE, 1000);
  assert.equal(under.status, 200, JSON.stringify(under.body));
  assert.deepEqual(under.body, {
    currency: "GBP",
    spent: 950,
    remaining: 50,
    percentUsed: 95,
    overBudget: false,
  });
  assert.deepEqual((await budget(WEBSITE, 900)).body, {
    currency: "GBP",
    spent: 950,
    remaining: 0,
    percentUsed: 105.6,
    overBudget: true,
  });
  assert.equal((await budget(WEBSITE, 950)).body.overBudget, false);
  assert.equal((await budget("5eedf00000000000000000ff", 100)).status, 404);
  assert.equal((await budget(WEBSITE, 0)).status, 400);

  const path = `/api/budget?projectId=${WEBSITE}&budget=1000`;
  assert.equal((await twin.call(path, { role: "member" })).status, 403);
  assert.equal((await twin.anonymous(path)).status, 401);
});
