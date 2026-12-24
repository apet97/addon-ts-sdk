// Acceptance tests, first written from the README and the page. Three of them were corrected after src was read. Every
// expected number is worked out by hand from the entries above it. Times are UTC; Belgrade is UTC+1 in winter, +2 in summer.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { addon } from "../src/generated/addon.js";
import {
  CLIENTS,
  lab,
  OTHER,
  OWNER,
  type Entry,
  type Lab,
  type Line,
} from "./lab.js";

const APOLLO = "00000000000000000000a001";
const BOREALIS = "00000000000000000000a002";
const BELGRADE = "Europe/Belgrade";
const NEW_YORK = "America/New_York";
const NOVEMBER = { from: "2026-11-01", through: "2026-11-30" };

/** [who, project, start, end, hourly rate in cents or null when not billable, cost rate in cents, currency] */
type Work = [
  string,
  string,
  string,
  string,
  (number | null)?,
  number?,
  string?,
];

const seeded = (work: Work[]): Entry[] =>
  work.map(
    (
      [userId, projectId, start, end, rate = 0, cost = 0, currency = "USD"],
      i,
    ) => ({
      id: (0xf001 + i).toString(16).padStart(24, "0"),
      userId,
      projectId,
      description: null,
      billable: rate !== null,
      type: "REGULAR",
      isLocked: false,
      tagIds: [],
      hourlyRate: { amount: rate ?? 0, currency },
      costRate: { amount: cost, currency },
      timeInterval: { start: start + ":00Z", end: end + ":00Z" },
    }),
  );
const entryId = (index: number) =>
  (0xf001 + index).toString(16).padStart(24, "0");

const WORK: Work[] = [
  // 2 h at 100.00: earned 200.00, cost 80.00
  [OWNER, APOLLO, "2026-11-02T09:00", "2026-11-02T11:00", 10_000, 4000],
  // 45 min, not billable: earned 0, cost 7.50
  [OTHER, APOLLO, "2026-11-03T12:00", "2026-11-03T12:45", null, 1000],
  // 1.5 h at 33.32: earned 49.98, cost 90.00, so a loss of 40.02
  [OTHER, BOREALIS, "2026-11-03T09:00", "2026-11-03T10:30", 3332, 6000],
  // Sunday 23:30 to Monday 01:30 in Belgrade, 2 h at 120.00: earned 240.00
  [OWNER, BOREALIS, "2026-11-08T22:30", "2026-11-09T00:30", 12_000, 0],
];

async function start(t: TestContext, work: Work[]): Promise<Lab> {
  const l = await lab(addon, { entries: seeded(work) });
  t.after(() => l.close());
  return l;
}

/** Pull as a spreadsheet does and return the CSV without its header, sorted: the README promises no row order. */
async function csv(l: Lab, url: string): Promise<string[]> {
  const response = await l.pull(url, "csv");
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return text.trim().split(/\r?\n/).slice(1).sort();
}

async function refused(l: Lab, url: string, status: number) {
  const response = await l.pull(url);
  const text = await response.text();
  assert.equal(response.status, status, text);
  assert.doesNotMatch(text, /level|lines|Apollo|Borealis/);
}

/** Act as a person of the workspace on Clockify itself. */
async function clockify(l: Lab, method: string, path: string, body?: unknown) {
  const response = await l.clock.fetch(
    `${l.clock.backendUrl}/workspaces/${l.clock.workspaceId}${path}`,
    {
      method,
      headers: { "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    },
  );
  assert.ok(response.ok, `${method} ${path}: ${await response.text()}`);
}

test("a feed gives each person's time, earnings, cost and profit per project, and the totals of the period", async (t) => {
  const l = await start(t, WORK);
  const definition = {
    ...NOVEMBER,
    timeZone: BELGRADE,
    metrics: ["duration", "earned", "cost", "profit"],
    by: "project,user",
  };
  const { url } = await l.create(definition);
  const row = (project: string, user: string, values: number[]) =>
    [
      "duration,seconds,",
      "earned,hundredths,USD",
      "cost,hundredths,USD",
      "profit,hundredths,USD",
    ].map(
      (metric, i) => `row,${project},${user},${metric},${values[i]},known,`,
    );
  const apollo = `${APOLLO},Apollo`;
  const borealis = `${BOREALIS},Borealis`;
  const owner = `${OWNER},Mock User`;
  const other = `${OTHER},Other User`;
  assert.deepEqual(
    await csv(l, url),
    [
      ...row(apollo, owner, [7200, 20_000, 8000, 12_000]),
      ...row(apollo, other, [2700, 0, 750, -750]),
      ...row(borealis, owner, [7200, 24_000, 0, 24_000]),
      ...row(borealis, other, [5400, 4998, 9000, -4002]),
      "total,,,,,duration,seconds,,22500,known,",
      "total,,,,,earned,hundredths,USD,48998,known,",
      "total,,,,,cost,hundredths,USD,17750,known,",
      "total,,,,,profit,hundredths,USD,31248,known,",
    ].sort(),
  );

  const one = await l.create({
    ...definition,
    metrics: ["entries", "billableDuration", "cost"],
    by: "none",
    users: OTHER,
  });
  assert.deepEqual(await csv(l, one.url), [
    "total,billableDuration,seconds,,5400,known,",
    "total,cost,hundredths,USD,9750,known,",
    "total,entries,count,,2,known,",
  ]);
});

test("a total is Clockify's total, rounded once, not the sum of rounded rows", async (t) => {
  // One minute at 33.30 an hour is 55.5 cents. Two of them are 111 cents, though each project shows 56.
  const l = await start(t, [
    [OWNER, APOLLO, "2026-11-02T09:00", "2026-11-02T09:01", 3330],
    [OTHER, BOREALIS, "2026-11-02T10:00", "2026-11-02T10:01", 3330],
  ]);
  const { url } = await l.create({ ...NOVEMBER, metrics: ["earned"] });
  assert.deepEqual(await csv(l, url), [
    `row,${APOLLO},Apollo,earned,hundredths,USD,56,known,`,
    `row,${BOREALIS},Borealis,earned,hundredths,USD,56,known,`,
    "total,,,earned,hundredths,USD,111,known,",
  ]);
});

test("a month begins and ends at midnight in the feed's time zone", async (t) => {
  const l = await start(t, [
    // Belgrade: 31 October 23:10. New York: 31 October.
    [OWNER, APOLLO, "2026-10-31T22:10", "2026-10-31T22:50"],
    // Belgrade: 1 November 00:30, across midnight UTC. New York: 31 October. 1 h
    [OWNER, APOLLO, "2026-10-31T23:30", "2026-11-01T00:30"],
    // 30 November in both. 30 min
    [OTHER, BOREALIS, "2026-11-30T22:15", "2026-11-30T22:45"],
    // Belgrade: 1 December 00:30. New York: 30 November 18:30. 1 h 10 min
    [OWNER, APOLLO, "2026-11-30T23:30", "2026-12-01T00:40"],
  ]);
  const month = async (timeZone: string) =>
    csv(l, (await l.create({ ...NOVEMBER, timeZone })).url);
  assert.deepEqual(await month(BELGRADE), [
    `row,${APOLLO},Apollo,duration,seconds,,3600,known,`,
    `row,${BOREALIS},Borealis,duration,seconds,,1800,known,`,
    "total,,,duration,seconds,,5400,known,",
  ]);
  assert.deepEqual(await month(NEW_YORK), [
    `row,${APOLLO},Apollo,duration,seconds,,4200,known,`,
    `row,${BOREALIS},Borealis,duration,seconds,,1800,known,`,
    "total,,,duration,seconds,,6000,known,",
  ]);
});

test("an entry counts with its whole time in the period in which it starts, also when it ends after the period", async (t) => {
  const l = await start(t, [
    // The last evening of October, until 01:00 in November. 2 h at 60.00
    [OWNER, APOLLO, "2026-10-31T23:00", "2026-11-01T01:00", 6000],
    // The last evening of November, until 02:00 in December. 3 h at 60.00
    [OTHER, BOREALIS, "2026-11-30T23:00", "2026-12-01T02:00", 6000],
  ]);
  const month = async (from: string, through: string) =>
    csv(
      l,
      (await l.create({ from, through, metrics: ["duration", "earned"] })).url,
    );
  assert.deepEqual(await month("2026-10-01", "2026-10-31"), [
    `row,${APOLLO},Apollo,duration,seconds,,7200,known,`,
    `row,${APOLLO},Apollo,earned,hundredths,USD,12000,known,`,
    "total,,,duration,seconds,,7200,known,",
    "total,,,earned,hundredths,USD,12000,known,",
  ]);
  assert.deepEqual(await month("2026-11-01", "2026-11-30"), [
    `row,${BOREALIS},Borealis,duration,seconds,,10800,known,`,
    `row,${BOREALIS},Borealis,earned,hundredths,USD,18000,known,`,
    "total,,,duration,seconds,,10800,known,",
    "total,,,earned,hundredths,USD,18000,known,",
  ]);
});

test("a metric that Clockify reports only for the whole feed is unknown in each row, and the JSON says where to find it", async (t) => {
  const l = await start(t, WORK);
  const metrics = ["entries", "billableDuration", "duration"];
  const { url } = await l.create({ ...NOVEMBER, metrics });
  const feed = (await (await l.pull(url, "json")).json()) as {
    lines: Line[];
    metrics: Record<string, { summary: { groupInstead: string | null } }>;
  };
  const values = (level: Line["level"]) =>
    metrics.map((metric) =>
      feed.lines
        .filter((line) => line.level === level && line.metric === metric)
        .map(({ value, status, reasons }) => [value, status, reasons]),
    );
  const none = [null, "unknown", "not-reported"];
  assert.deepEqual(values("row"), [
    [none, none],
    [none, none],
    [
      [9900, "known", ""],
      [12_600, "known", ""],
    ],
  ]);
  // 2 h, 1.5 h and 2 h of the four entries are billable.
  assert.deepEqual(values("total"), [
    [[4, "known", ""]],
    [[19_800, "known", ""]],
    [[22_500, "known", ""]],
  ]);
  const instead = metrics.map(
    (metric) => feed.metrics[metric]!.summary.groupInstead,
  );
  assert.match(instead[0]!, /detailed report/);
  assert.match(instead[1]!, /detailed report/);
  assert.equal(instead[2], null);
});

test("the last N days end today in the feed's time zone, also when the clocks change, and move on each day", async (t) => {
  // Belgrade: Monday 26 October 00:10, the day after summer time ended. New York: Sunday 25 October 19:10.
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-10-25T23:10:00Z"),
  });
  const l = await start(t, [
    [OWNER, APOLLO, "2026-10-24T21:00", "2026-10-24T21:50"], // Belgrade 24 October, 23:00
    [OTHER, APOLLO, "2026-10-24T22:10", "2026-10-24T22:20"], // Belgrade 25 October, 00:10. 600 s
    [OWNER, BOREALIS, "2026-10-25T22:30", "2026-10-25T22:50"], // Belgrade 25 October, 23:30. 1200 s
    [OTHER, BOREALIS, "2026-10-25T23:01", "2026-10-25T23:06"], // Belgrade 26 October, 00:01. 300 s
  ]);
  const last = async (days: number, timeZone: string) =>
    (await l.create({ range: "last", days, timeZone, by: "none" })).url;
  const total = (seconds: number) => [
    `total,duration,seconds,,${seconds},known,`,
  ];
  const twoDays = await last(2, BELGRADE);
  assert.deepEqual(await csv(l, twoDays), total(2100));
  assert.deepEqual(await csv(l, await last(1, BELGRADE)), total(300));
  assert.deepEqual(await csv(l, await last(1, NEW_YORK)), total(1500));
  t.mock.timers.setTime(Date.parse("2026-10-26T23:10:00Z"));
  assert.deepEqual(await csv(l, twoDays), total(300));
});

test("the next refresh shows an edited and a deleted entry, and a timer started later leaves a past month alone", async (t) => {
  const l = await start(t, WORK);
  const { url } = await l.create({ ...NOVEMBER, timeZone: BELGRADE });
  const totals = async () => (await csv(l, url)).at(-1);
  assert.equal(await totals(), "total,,,duration,seconds,,22500,known,");

  // The owner's two hours on Apollo become three on Borealis, then the night on Borealis goes.
  await clockify(l, "PUT", "/time-entries/" + entryId(0), {
    start: "2026-11-02T09:00:00Z",
    end: "2026-11-02T12:00:00Z",
    projectId: BOREALIS,
    billable: true,
    description: "Moved",
  });
  await clockify(l, "DELETE", "/time-entries/" + entryId(3));
  const after = [
    `row,${APOLLO},Apollo,duration,seconds,,2700,known,`,
    `row,${BOREALIS},Borealis,duration,seconds,,16200,known,`,
    "total,,,duration,seconds,,18900,known,",
  ];
  assert.deepEqual(await csv(l, url), after);

  await clockify(l, "POST", "/time-entries", {
    start: "2026-12-16T11:00:00Z",
    projectId: APOLLO,
    description: "Still running",
  });
  assert.deepEqual(await csv(l, url), after);
});

test("money in two currencies stays in two lines, and the columns do not change when the second one appears", async (t) => {
  const l = await start(t, [
    [OWNER, APOLLO, "2026-11-02T09:00", "2026-11-02T10:00", 10_000],
    [OTHER, BOREALIS, "2026-11-02T09:30", "2026-11-02T10:30", 5000],
    [OTHER, BOREALIS, "2026-11-10T09:00", "2026-11-10T11:00", 7500, 0, "EUR"],
  ]);
  l.clock.configure({
    currencies: [{ code: "USD", isDefault: true }, { code: "EUR" }],
  });
  const header = async (url: string) =>
    (await (await l.pull(url, "csv")).text()).split(/\r?\n/)[0];
  const one = await l.create({
    from: "2026-11-01",
    through: "2026-11-07",
    metrics: ["earned"],
  });
  const two = await l.create({ ...NOVEMBER, metrics: ["earned"] });
  const columns =
    "level,project,project_name,metric,unit,currency,value,status,reasons";
  assert.equal(await header(one.url), columns);
  assert.equal(await header(two.url), columns);
  assert.deepEqual(await csv(l, two.url), [
    `row,${APOLLO},Apollo,earned,hundredths,USD,10000,known,`,
    `row,${BOREALIS},Borealis,earned,hundredths,EUR,15000,known,`,
    `row,${BOREALIS},Borealis,earned,hundredths,USD,5000,known,`,
    "total,,,earned,hundredths,EUR,15000,known,",
    "total,,,earned,hundredths,USD,15000,known,",
  ]);
});

test("an amount that Clockify hides, leaves out or gives without a currency is unknown with its reason, never 0", async (t) => {
  const l = await start(t, WORK);
  const { url } = await l.create({
    ...NOVEMBER,
    metrics: ["duration", "earned"],
  });
  const unknown = async (reason: string) => {
    assert.deepEqual(await csv(l, url), [
      `row,${APOLLO},Apollo,duration,seconds,,9900,known,`,
      `row,${APOLLO},Apollo,earned,hundredths,,,unknown,${reason}`,
      `row,${BOREALIS},Borealis,duration,seconds,,12600,known,`,
      `row,${BOREALIS},Borealis,earned,hundredths,,,unknown,${reason}`,
      "total,,,duration,seconds,,22500,known,",
      `total,,,earned,hundredths,,,unknown,${reason}`,
    ]);
    const { lines } = (await (await l.pull(url, "json")).json()) as {
      lines: { metric: string; value: unknown }[];
    };
    assert.deepEqual(
      lines.filter((line) => line.metric === "earned").map((l) => l.value),
      [null, null, null],
    );
  };
  // Clockify answers 403 to a report that asks for amounts which the caller may not see.
  l.rewrite((body, answer) =>
    body.amountShown === "HIDE_AMOUNT"
      ? answer()
      : Promise.resolve(
          Response.json({ code: 403, message: "Forbidden" }, { status: 403 }),
        ),
  );
  await unknown("hidden");
  // An amount whose currency is null, as a weekly report shows it to a caller who may not see rates.
  l.rewrite(async (_body, answer) => {
    const text = await (await answer()).text();
    return Response.json(
      JSON.parse(text.replaceAll('"currency":"USD"', '"currency":null')),
    );
  });
  await unknown("missing-currency");
  // An empty list of amounts says nothing about the money.
  l.rewrite(async (_body, answer) =>
    Response.json(
      JSON.parse(await (await answer()).text(), (key, value: unknown) =>
        key === "amounts" ? [] : value,
      ),
    ),
  );
  await unknown("not-reported");
});

test("rows by user or by client carry the right names, and a name that looks like a formula stays text", async (t) => {
  const l = await start(t, [
    [OWNER, APOLLO, "2026-11-02T09:00", "2026-11-02T10:00"],
    [OTHER, BOREALIS, "2026-11-03T09:00", "2026-11-03T09:30"],
  ]);
  const [acme, globex] = CLIENTS;
  for (const [id, name] of [
    [OWNER, '=HYPERLINK("x",A1)'],
    [OTHER, "@Other"],
    [acme, "-Acme"],
    [BOREALIS, "+Borealis"],
  ])
    for (const record of [
      l.clock.state.users,
      l.clock.state.clients,
      l.clock.state.projects,
    ].flat() as { id: string; name: string }[])
      if (record.id === id) record.name = name!;
  const by = async (grouping: string) =>
    csv(l, (await l.create({ ...NOVEMBER, by: grouping })).url);
  assert.deepEqual(
    await by("user"),
    [
      `row,${OWNER},"'=HYPERLINK(""x"",A1)",duration,seconds,,3600,known,`,
      `row,${OTHER},'@Other,duration,seconds,,1800,known,`,
      "total,,,duration,seconds,,5400,known,",
    ].sort(),
  );
  assert.deepEqual(await by("client"), [
    `row,${acme},'-Acme,duration,seconds,,3600,known,`,
    `row,${globex},Globex,duration,seconds,,1800,known,`,
    "total,,,duration,seconds,,5400,known,",
  ]);
  assert.deepEqual(await by("client,project"), [
    `row,${acme},'-Acme,${APOLLO},Apollo,duration,seconds,,3600,known,`,
    `row,${globex},Globex,${BOREALIS},'+Borealis,duration,seconds,,1800,known,`,
    "total,,,,,duration,seconds,,5400,known,",
  ]);
});

test("a member who is not an admin can not see, define, rotate or revoke a feed", async (t) => {
  const l = await start(t, WORK);
  const { url, feed } = await l.create({ ...NOVEMBER, name: "Payroll" });
  l.member(OTHER, { admin: false });
  const member = { user: OTHER };
  const page = await l.clock.sendComponent("/components/feeds", member);
  assert.equal(page.status, 403);
  assert.doesNotMatch(await page.text(), /Payroll/);
  const definition = {
    name: "Mine",
    metrics: ["earned"],
    by: "none",
    range: "last",
    days: 7,
    timeZone: "UTC",
    format: "csv",
  };
  for (const [path, body] of [
    ["/actions/create", definition],
    ["/actions/rotate", { feed }],
    ["/actions/revoke", { feed }],
  ] as const) {
    const reply = await l.clock.sendFromComponent(path, {
      ...member,
      method: "POST",
      body,
    });
    assert.equal(reply.status, 403, path);
  }
  assert.equal((await csv(l, url)).length, 3);
});

test("a feed serves only while the admin who defined it is an active admin, whoever rotated its URL", async (t) => {
  const l = await start(t, WORK);
  // The owner and the second admin each define a feed, and each rotates the feed of the other.
  const owners = await l.create(NOVEMBER);
  const admins = await l.create(NOVEMBER, OTHER);
  const rotate = async (feed: string, user: string) =>
    String((await l.action("/actions/rotate", { feed }, user)).url);
  const ofOwner = await rotate(owners.feed, OTHER);
  const ofAdmin = await rotate(admins.feed, OWNER);
  const served = async (url: string) =>
    assert.equal((await csv(l, url)).length, 3);
  await served(ofAdmin);

  l.member(OTHER, { admin: false });
  await refused(l, ofAdmin, 403);
  await served(ofOwner);
  // A new address does not bring such a feed back, and the answer says so.
  const again = await l.action("/actions/rotate", { feed: admins.feed }, OWNER);
  assert.match(
    String(again.message),
    / It gives no data now: the admin who made this feed is not an admin of the workspace\. Ask an admin to make it again\.$/,
  );
  await refused(l, String(again.url), 403);
  l.member(OTHER, { admin: true, active: false });
  await refused(l, String(again.url), 403);
  await served(ofOwner);
  l.member(OTHER, { active: true });
  await served(String(again.url));
});

test("a new address that fails, because Clockify is down, leaves the old one", async (t) => {
  const l = await start(t, WORK);
  const { feed, url } = await l.create(NOVEMBER);
  l.clock.inject({
    kind: "server-error",
    operation: "users.list",
    caller: "addon",
    remaining: 1000,
  });
  const reply = await l.clock.sendFromComponent("/actions/rotate", {
    method: "POST",
    body: { feed },
  });
  assert.ok(reply.status >= 500, String(reply.status));
  l.clock.clearFaults();
  assert.equal((await csv(l, url)).length, 3);
});

test("a rotated, revoked or uninstalled URL answers 401 for good, and the other feeds go on", async (t) => {
  const l = await start(t, WORK);
  const first = await l.create({ ...NOVEMBER, name: "First" });
  const second = await l.create({ ...NOVEMBER, name: "Second" });
  const { url } = await l.action("/actions/rotate", { feed: first.feed });
  await refused(l, first.url, 401);
  // A client that keeps the key out of the URL sends it as a bearer token.
  const target = new URL(String(url));
  const authorization = "Bearer " + target.searchParams.get("key");
  target.search = "";
  const bearer = await l.app.fetchHandler(
    new Request(target, { headers: { authorization } }),
  );
  assert.equal(bearer.status, 200);
  await refused(l, target.href, 401);

  await l.action("/actions/revoke", { feed: first.feed });
  await refused(l, String(url), 401);
  assert.equal((await csv(l, second.url)).length, 3);

  await l.clock.sendLifecycle("DELETED");
  await refused(l, second.url, 401);
  await l.clock.sendLifecycle("INSTALLED");
  await refused(l, second.url, 401);
  const page = await (await l.clock.sendComponent("/components/feeds")).text();
  assert.doesNotMatch(page, /First|Second/);
});

test("when Clockify fails or limits a report the pull is an error without numbers, and the next one is right", async (t) => {
  const l = await start(t, WORK);
  const { url } = await l.create({ ...NOVEMBER, metrics: ["earned", "cost"] });
  // Earnings arrive, the cost report does not: half an answer must not look like a whole one.
  const answers = [
    () => new Response("Bad gateway", { status: 502 }),
    () =>
      Response.json(
        { message: "Too many requests!" },
        { status: 429, headers: { "retry-after": "1" } },
      ),
  ];
  for (const failure of answers) {
    let sent = 0;
    l.rewrite((body, answer) => {
      if (body.amountShown !== "COST") return answer();
      sent += 1;
      return Promise.resolve(failure());
    });
    await refused(l, url, 503);
    assert.ok(sent > 0, "The feed asked for no cost report.");
  }
  l.rewrite(undefined);
  const lines = await csv(l, url);
  assert.deepEqual(lines.slice(-2), [
    "total,,,cost,hundredths,USD,17750,known,",
    "total,,,earned,hundredths,USD,48998,known,",
  ]);
});
