import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

// The emulator's owner installs the add-on and is the viewer.
const OWNER = "000000000000000000000002";
// A project the emulator already has, and its client.
const JOINED = "000000000000000000000a01";
const MOCK_CLIENT = "000000000000000000000d01";
// A client with two projects, for the test of the page.
const NORTHWIND = "00000000000000000000d0d1";
const WEBSITE = "00000000000000000000a0a1";
const APP = "00000000000000000000a0a2";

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
test("the page bills the chosen client for this month, and refuses a member", async (t) => {
  // Tokyo is UTC+9 all year. There it is 1:00 on November 1. In UTC it is still October.
  const work = { projectId: JOINED, billable: true, rate: 10000 };
  const northwind = {
    clientId: NORTHWIND,
    clientName: "Northwind",
    billable: true,
  };
  const twin = await startTwin(t, {
    timeZone: "Asia/Tokyo",
    now: "2026-10-31T16:00:00Z",
    seed: {
      clients: [{ id: NORTHWIND, name: "Northwind" }],
      projects: [
        { ...northwind, id: WEBSITE, name: "Website" },
        { ...northwind, id: APP, name: "App" },
      ],
      entries: [
        entry("2026-10-31T14:59:00Z", 4, work), // Oct 31, 23:59
        entry("2026-10-31T15:00:00Z", 31 / 60, work), // Nov 1, the first instant. Billed: 45 minutes
        entry("2026-11-30T14:59:00Z", 0.5, work), // Nov 30, 23:59. Billed: 30 minutes
        entry("2026-11-30T15:00:00Z", 8, work), // Dec 1, the first instant
        entry("2026-11-12T03:00:00Z", 2, { ...work, projectId: WEBSITE }),
        entry("2026-11-13T03:00:00Z", 1, { ...work, projectId: APP }),
      ],
    },
  });
  const open = async (address: string) => {
    const page = await twin.clock.sendComponent(address);
    assert.equal(page.status, 200);
    return page.text();
  };
  const first = await open("/preview");
  assert.deepEqual(rows(first), [["Joined Project", "1.25", "$125.00"]]);
  assert.match(first, /Invoice for Mock Client/);
  assert.match(first, /Total: \$125\.00</);
  const path = `/preview?clientId=${NORTHWIND}`;
  const second = await open(path);
  assert.deepEqual(rows(second), [
    ["App", "1.00", "$100.00"],
    ["Website", "2.00", "$200.00"],
  ]);
  assert.match(second, /Invoice for Northwind/);
  assert.match(second, /Total: \$300\.00</);
  assert.deepEqual(rows(await open(`${path}&from=2026-11-13&to=2026-11-13`)), [
    ["App", "1.00", "$100.00"],
  ]);
  const wrong = `${path}&from=2026-11-13&to=2026-11-12`;
  assert.equal((await twin.clock.sendComponent(wrong)).status, 400);
  assert.equal(
    (await twin.clock.sendComponent("/preview", { role: "member" })).status,
    403,
  );
});

test("the page says that there is nothing to bill when no project has a client", async (t) => {
  const twin = await startTwin(t, {
    // Clockify answers the list without the projects that have a client.
    transport: async (request, send) => {
      const answer = await send(request);
      if (!/\/projects(\?|$)/.test(request.url)) return answer;
      const projects = (await answer.json()) as { clientId: string }[];
      return Response.json(projects.filter((project) => !project.clientId));
    },
  });
  const page = await twin.clock.sendComponent("/preview");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /No project has a client/);
});

test("the page shows plain numbers when the workspace names no currency", async (t) => {
  const twin = await startTwin(t, {
    seed: {
      entries: [
        entry("2026-11-10T09:00:00Z", 12.5, {
          projectId: JOINED,
          billable: true,
          rate: 10000,
        }),
      ],
    },
    transport: async (request, send) => {
      const answer = await send(request);
      if (!/\/workspaces\/\w+$/.test(request.url)) return answer;
      const { currencies, hourlyRate, ...workspace } =
        (await answer.json()) as Record<string, unknown>;
      assert.ok(currencies && hourlyRate);
      return Response.json(workspace);
    },
  });
  const page = await twin.clock.sendComponent(
    "/preview?from=2026-11-10&to=2026-11-10",
  );
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.deepEqual(rows(html), [["Joined Project", "12.50", "1,250.00"]]);
  assert.match(html, /Total: 1,250\.00</);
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
