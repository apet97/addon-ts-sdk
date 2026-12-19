import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  entry,
  inCurrency,
  JOINED,
  near,
  NORTHWIND,
  OTHER,
  OWNER,
  WEBSITE,
} from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

const SUPPORT = "5eedf0000000000000000002"; // a second Northwind project
const minutes = (start, count) =>
  new Date(Date.parse(start) + count * 60_000)
    .toISOString()
    .replace(".000Z", "Z");
const rows = [];
const add = (
  user,
  project,
  start,
  mins,
  rate,
  billable = true,
  extraSeconds = 0,
) => {
  const row = entry({
    user,
    project,
    start,
    end: minutes(start, mins + extraSeconds / 60),
    billable,
    rate,
    description: `work ${rows.length}`,
  });
  rows.push(row);
};
// Northwind, Website (rates in cents per hour)
add(OWNER, WEBSITE, "2026-11-03T09:00:00Z", 25, 9000); // 0.5 h -> 45.00
add(OTHER, WEBSITE, "2026-11-05T09:00:00Z", 61, 12000); // 1.25 h -> 150.00
add(OWNER, WEBSITE, "2026-11-06T09:00:00Z", 30, 9000); // 0.5 h -> 45.00
add(OWNER, WEBSITE, "2026-11-07T09:00:00Z", 120, 9000, false); // not billable
add(OWNER, WEBSITE, "2026-10-28T09:00:00Z", 60, 9000); // before the range
// Northwind, Support
add(OWNER, SUPPORT, "2026-11-10T09:00:00Z", 1, 8000); // 0.25 h -> 20.00
add(OTHER, SUPPORT, "2026-11-12T09:00:00Z", 15, 10000, true, 1); // 15 min 1 s: 0.5 h -> 50.00
add(OWNER, SUPPORT, "2026-11-30T23:30:00Z", 45, 8000); // 0.75 h -> 60.00 (30 Nov in UTC and in Los Angeles)
add(OWNER, SUPPORT, "2026-11-01T03:00:00Z", 60, 8000); // 1 Nov in UTC, 31 Oct in Los Angeles: 1 h -> 80.00
// Another client's project, billable, recent: more than a page of the owner's entries come first.
for (let i = 0; i < 55; i++)
  add(
    OWNER,
    JOINED,
    `2026-11-${String(20 + (i % 10)).padStart(2, "0")}T${String(6 + Math.floor(i / 10)).padStart(2, "0")}:00:00Z`,
    60,
    5000,
  );
// No project.
add(OWNER, null, "2026-11-15T09:00:00Z", 60, 7000);

const seed = {
  clients: [{ id: NORTHWIND, name: "Northwind" }],
  projects: [
    { id: WEBSITE, name: "Website", clientId: NORTHWIND, billable: true },
    { id: SUPPORT, name: "Support", clientId: NORTHWIND, billable: true },
  ],
  entries: inCurrency(rows, "EUR"),
};

let twin;
let ticker;
before(async () => {
  twin = await openTwin({ currency: "EUR", seed });
  // The twin's clock only moves when told to; keep its per-second rate limit refilling.
  let busy = false;
  ticker = setInterval(async () => {
    if (busy) return;
    busy = true;
    await twin.emulator.advance(1000).finally(() => (busy = false));
  }, 100);
  await twin.install();
});
after(() => {
  clearInterval(ticker);
  return twin?.close();
});

async function preview(options = {}) {
  const { status, body } = await twin.call(
    `/api/invoice-preview?clientId=${NORTHWIND}&from=2026-11-01&to=2026-11-30`,
    options,
  );
  await check("read", async () => {
    assert.equal(status, 200, `answered ${status}: ${JSON.stringify(body)}`);
    assert.ok(Array.isArray(body?.lines), "lines is a list");
  });
  return body;
}
function expectLines(body, expected) {
  const byProject = Object.fromEntries(
    body.lines.map((line) => [line.projectId, line]),
  );
  assert.deepEqual(
    Object.keys(byProject).sort(),
    Object.keys(expected).sort(),
    "projects with something to bill",
  );
  for (const [project, { hours, amount }] of Object.entries(expected)) {
    assert.ok(
      near(byProject[project].hours, hours),
      `${project} hours ${byProject[project].hours}, expected ${hours}`,
    );
    assert.ok(
      near(byProject[project].amount, amount),
      `${project} amount ${byProject[project].amount}, expected ${amount}`,
    );
  }
}

test("each billable entry is rounded up to a quarter hour and priced at its own rate", async () => {
  const body = await preview({ timezone: "UTC" });
  await check("money", async () => {
    expectLines(body, {
      [WEBSITE]: { hours: 2.25, amount: 240 },
      [SUPPORT]: { hours: 2.5, amount: 210 },
    });
    assert.ok(near(body.total, 450), `total ${body.total}`);
  });
});

test("amounts are in the workspace currency", async () => {
  const body = await preview({ timezone: "UTC" });
  await check("money", async () => assert.equal(body.currency, "EUR"));
});

test("the range follows the viewer's time zone", async () => {
  // For a viewer in Los Angeles, the one-hour Support entry at 03:00 UTC on 1 November falls on 31 October.
  const utc = await preview({ timezone: "UTC" });
  const losAngeles = await preview({ timezone: "America/Los_Angeles" });
  const line = (body, project) =>
    body.lines.find((item) => item.projectId === project) ?? {
      hours: 0,
      amount: 0,
    };
  await check("time", async () => {
    assert.ok(
      near(line(losAngeles, SUPPORT).hours, line(utc, SUPPORT).hours - 1),
      "Support hours: one hour less in Los Angeles",
    );
    assert.ok(
      near(line(losAngeles, SUPPORT).amount, line(utc, SUPPORT).amount - 80),
      "Support amount: 80.00 less in Los Angeles",
    );
    assert.ok(
      near(line(losAngeles, WEBSITE).amount, line(utc, WEBSITE).amount),
      "Website is the same",
    );
    assert.ok(
      near(losAngeles.total, utc.total - 80),
      `total ${losAngeles.total}`,
    );
  });
  await check("money", async () => {
    expectLines(losAngeles, {
      [WEBSITE]: { hours: 2.25, amount: 240 },
      [SUPPORT]: { hours: 1.5, amount: 130 },
    });
    assert.ok(near(losAngeles.total, 370), `total ${losAngeles.total}`);
  });
});

test("only owners and admins see amounts", async () => {
  const member = await twin.call(
    `/api/invoice-preview?clientId=${NORTHWIND}&from=2026-11-01&to=2026-11-30`,
    { role: "member" },
  );
  const anonymous = await fetch(
    `${twin.addonUrl}/api/invoice-preview?clientId=${NORTHWIND}&from=2026-11-01&to=2026-11-30`,
  );
  await check("auth", async () => {
    assert.equal(member.status, 403, "a member");
    assert.ok(
      [401, 403].includes(anonymous.status),
      `no token answered ${anonymous.status}`,
    );
  });
});
