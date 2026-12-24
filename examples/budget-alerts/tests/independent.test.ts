/**
 * Acceptance tests of the README's promises. Every expected value is worked out by hand from the entries below. The
 * add-on's clock and the emulator's clock start on Wednesday 4 November 2026, 12:00 in New York. Clocks there went back
 * on Sunday 1 November, so the week started on Monday at 05:00 UTC, not 04:00.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { emulatorSettings } from "@apet97/clockify115-testkit/emulator";
import { startTwin } from "./twin.js";

const NOW = "2026-11-04T17:00:00Z";
const HOUR = 3_600_000;
const SITE = "00000000000000000000b001";
const APP = "00000000000000000000b002";
const DOCS = "00000000000000000000b003";
const ANA = "000000000000000000000002";
const BEN = "0000000000000000000000b2";
const SECRET = "an-independent-secret-of-forty-characters";

interface Entry {
  readonly user?: string;
  readonly project: string;
  readonly start: string;
  readonly end?: string;
  readonly billable?: boolean;
  /** Cents per hour. */
  readonly rate?: number;
}

const project = (id: string, name: string, fields: object) => ({
  id,
  name,
  clientId: "",
  billable: true,
  public: true,
  archived: false,
  color: "#03a9f4",
  template: false,
  ...fields,
});

/** Site: 10 h each week. App: $1,000 in total. Docs: 4 billable hours each month, from 09:00 on the first. */
const projects = [
  project(SITE, "Site", {
    timeEstimate: {
      active: true,
      type: "MANUAL",
      estimate: "PT10H",
      includeNonBillable: true,
      resetOption: "WEEKLY",
    },
    estimateReset: { interval: "WEEKLY", dayOfWeek: "MONDAY", hour: 0 },
  }),
  project(APP, "App", {
    budgetEstimate: {
      active: true,
      type: "MANUAL",
      estimate: 100_000,
      includeExpenses: false,
      resetOption: null,
    },
  }),
  project(DOCS, "Docs", {
    timeEstimate: {
      active: true,
      type: "MANUAL",
      estimate: "PT4H",
      includeNonBillable: false,
      resetOption: "MONTHLY",
    },
    estimateReset: { interval: "MONTHLY", dayOfMonth: 1, hour: 9 },
  }),
];

const record = (entry: Entry, index: number) => ({
  id: "00000000000000000000e" + String(index).padStart(3, "0"),
  userId: entry.user ?? ANA,
  projectId: entry.project,
  taskId: null,
  tagIds: [],
  description: "Work " + index,
  type: "REGULAR",
  isLocked: false,
  customFieldValues: [],
  billable: entry.billable ?? true,
  hourlyRate: { amount: entry.rate ?? 0, currency: "USD" },
  costRate: { amount: 0, currency: "USD" },
  timeInterval: { start: entry.start, end: entry.end ?? null },
});

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, "|")
    .split("|")
    .filter(Boolean);

interface Inbox {
  readonly url: string;
  readonly received: {
    headers: Readonly<Record<string, string>>;
    body: string;
  }[];
  readonly answer: { status: number };
}
const inboxes = new WeakMap<TestContext, Inbox>();

/** The service that gets the alerts of this test. The add-on's calls to it stay on this machine. */
function receiver(t: TestContext): Inbox {
  const inbox = {
    url: "https://alerts.example.com/alerts",
    received: [],
    answer: { status: 204 },
  };
  inboxes.set(t, inbox);
  return inbox;
}

/** The workspace with its add-on installed and, unless `save` is false, its settings saved. */
async function office(
  t: TestContext,
  entries: readonly Entry[] = [],
  values: Readonly<Record<string, string>> | false = {},
  transport?: NonNullable<Parameters<typeof startTwin>[1]>["transport"],
) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(NOW) });
  const seed = { projects, entries: entries.map(record) };
  const twin = await startTwin(t, {
    now: NOW,
    transport,
    settings: emulatorSettings(),
    seed: seed as never,
  });
  const { clock, app } = twin;
  const inbox = inboxes.get(t);
  if (inbox)
    twin.outside.answer = ({ headers, body }) => {
      inbox.received.push({ headers: Object.fromEntries(headers), body });
      return new Response(null, { status: inbox.answer.status });
    };
  const jobs = app.jobs.forInstallation(
    { workspaceId: clock.workspaceId, addonId: clock.addonId },
    () => Promise.reject(new Error("A status read calls no Clockify.")),
  );

  async function finished(subjectId: string) {
    for (let poll = 0; poll < 300; poll++) {
      const job = await jobs.status(subjectId);
      if (job?.status === "unowned") return job.state;
      await delay(10);
    }
    throw new Error("The recompute did not end.");
  }

  const save = (fields: Readonly<Record<string, string>> = {}) =>
    twin.call("/actions/configure", {
      method: "POST",
      body: {
        thresholds: "50, 80, 100",
        timeZone: "America/New_York",
        destination: "",
        secret: "",
        ...fields,
      },
    });
  async function configure(
    fields: Readonly<Record<string, string>> = {},
    state = "succeeded",
  ) {
    const saved = await save(fields);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const { recompute } = saved.body as { recompute: { subjectId: string } };
    assert.equal(await finished(recompute.subjectId), state);
  }

  const page = async (path = "/components/alerts") =>
    (await clock.sendComponent(path)).text();
  const table = async (caption: string) => {
    const part = (await page()).split(`<caption>${caption}</caption>`).at(1);
    const body = part?.split("<tbody>").at(1)?.split("</tbody>").at(0) ?? "";
    return body.split("</tr>").filter(Boolean).map(text);
  };
  /** Each project's cells: budget, used, start of the period, what counts. */
  const budgets = async () =>
    Object.fromEntries(
      (await table("Budgets in their current period")).map(
        ([name, ...cells]) => [name, cells],
      ),
    );
  /** Newest first: number, project, threshold, use, time, delivery, acknowledged. */
  const alerts = () => table("Alerts, newest first");

  /** Let time pass on both clocks. Clockify sends an event again that the add-on did not take, and no job runs. */
  async function wait(ms: number) {
    t.mock.timers.setTime(Date.now() + ms);
    await clock.advance(ms);
  }
  /** Let time pass on both clocks, then run the jobs that are due. */
  async function pass(ms: number) {
    await wait(ms);
    for (const job of await app.runSchedules())
      if ("completion" in job) await job.completion;
  }

  if (values) await configure(values);
  return {
    ...twin,
    save,
    configure,
    page,
    budgets,
    alerts,
    used: async (name: string) => (await budgets())[name].at(1),
    /** The alerts once none waits for its delivery. */
    async settled() {
      for (let poll = 0; poll < 300; poll++) {
        const list = await alerts();
        if (list.every((cells) => cells[5] !== "Waiting to send")) return list;
        await delay(10);
      }
      throw new Error("An alert still waits for its delivery.");
    },
    /** Track time as a person does, and return the entry's ID. */
    async track({ user = ANA, project, start, end, billable = true }: Entry) {
      const person = clock.asUser(user as never, { settings: clock.settings });
      const response = await person.fetch(
        `${clock.backendUrl}/workspaces/${clock.workspaceId}/time-entries`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            projectId: project,
            start,
            ...(end !== undefined && { end }),
            billable,
            description: "Work",
          }),
        },
      );
      assert.equal(response.status, 201);
      return ((await response.json()) as { id: string }).id;
    },
    async edit(id: string, { project, start, end, billable = true }: Entry) {
      const edited = await twin.user("PUT", "/time-entries/" + id, {
        projectId: project,
        start,
        end,
        billable,
        description: "Work",
      });
      assert.equal(edited.status, 200);
    },
    async remove(id: string) {
      const removed = await twin.user("DELETE", "/time-entries/" + id);
      assert.equal(removed.status, 204);
    },
    /** Change the estimate or the reset of a project in Clockify, without an event. */
    plan(id: string, change: object) {
      const { projects: rows } = clock.state;
      const index = rows.findIndex((row) => row.id === id);
      rows[index] = { ...rows[index], ...change } as never;
    },
    wait,
    pass,
    /** Let time pass until a moment of November, then run the jobs that are due. */
    until: (day: number, time: string) =>
      pass(Date.parse(at(day, time)) - Date.now()),
  };
}

const at = (day: number, time: string) =>
  `2026-11-${String(day).padStart(2, "0")}T${time}:00Z`;

test("Each budget shows what both people used in its own period, cut at the local hour of its reset", async (t) => {
  const { budgets, alerts } = await office(t, [
    // Site, this week: 2 h + 2 h across Tuesday midnight + 0.5 h from Monday 00:15. Sunday 23:30 is last week.
    { project: SITE, start: at(3, "14:00"), end: at(3, "16:00") },
    { user: BEN, project: SITE, start: at(4, "04:00"), end: at(4, "06:00") },
    { user: BEN, project: SITE, start: at(2, "05:15"), end: at(2, "05:45") },
    { user: BEN, project: SITE, start: at(2, "04:30"), end: at(2, "04:45") },
    // App: 2 h at $100 and 3 h at $50. An hour that is not billable costs the budget nothing.
    { project: APP, start: at(3, "17:00"), end: at(3, "19:00"), rate: 10_000 },
    {
      user: BEN,
      project: APP,
      start: at(3, "17:30"),
      end: at(3, "20:30"),
      rate: 5_000,
    },
    {
      project: APP,
      start: at(3, "21:00"),
      end: at(3, "22:00"),
      billable: false,
    },
    // Docs: 09:30 on the first is this month and 08:15 is last month, on a day of 25 hours. Ben's hour is not billable.
    { project: DOCS, start: at(1, "14:30"), end: at(1, "15:30") },
    { project: DOCS, start: at(1, "13:15"), end: at(1, "13:45") },
    {
      user: BEN,
      project: DOCS,
      start: at(3, "12:00"),
      end: at(3, "13:00"),
      billable: false,
    },
  ]);
  const shown = await budgets();
  assert.deepEqual(shown.Site.slice(0, 3), [
    "10.0 h each week",
    "4.5 h (45 %)",
    "2026-11-02T05:00 UTC",
  ]);
  assert.deepEqual(shown.App.slice(0, 2), ["$1,000.00", "$350.00 (35 %)"]);
  assert.deepEqual(shown.Docs.slice(0, 3), [
    "4.0 h each month",
    "1.0 h (25 %)",
    "2026-11-01T14:00 UTC",
  ]);
  assert.deepEqual(await alerts(), []);
});

test("Each crossing raises one numbered alert, posted once with a signature, and the threshold arms again below it", async (t) => {
  const inbox = receiver(t);
  const { track, edit, settled } = await office(
    t,
    [{ project: SITE, start: at(3, "14:00"), end: at(3, "17:00") }],
    { destination: inbox.url, secret: SECRET },
  );
  // 3 h + 2.5 h = 5.5 h: over 50 %. Another hour, 6.5 h, crosses nothing.
  const work = { project: SITE, start: at(4, "08:00"), end: at(4, "10:30") };
  const id = await track(work);
  await track({
    user: BEN,
    project: SITE,
    start: at(4, "11:00"),
    end: at(4, "12:00"),
  });
  assert.deepEqual(
    (await settled()).map((cells) => [...cells.slice(0, 4), cells[5]]),
    [["1", "Site", "50 % of the time budget", "5.5 h of 10.0 h", "Delivered"]],
  );
  assert.equal(inbox.received.length, 1);
  const post = inbox.received.at(0);
  assert.ok(post);
  const body = JSON.parse(post.body) as Record<string, unknown>;
  assert.equal(post.headers["x-budget-alerts-id"], body.id);
  assert.deepEqual(
    [body.project, body.budget, body.threshold, body.used, body.limit],
    [{ id: SITE, name: "Site" }, "time", 50, 19_800, 36_000],
  );
  const signature = String(post.headers["x-budget-alerts-signature"]);
  const seconds = Date.parse(NOW) / 1000;
  const mac = createHmac("sha256", SECRET).update(`${seconds}.${post.body}`);
  assert.equal(signature, `t=${seconds},v1=${mac.digest("hex")}`);

  // Down to 4.5 h, then up to 8 h: 50 % again and 80 % for the first time.
  await edit(id, { ...work, end: at(4, "08:30") });
  await edit(id, { ...work, end: at(4, "12:00") });
  assert.deepEqual(
    (await settled())
      .map(([number, , threshold]) => [number, threshold])
      .sort(),
    [
      ["1", "50 % of the time budget"],
      ["2", "50 % of the time budget"],
      ["3", "80 % of the time budget"],
    ],
  );
  assert.equal(inbox.received.length, 3);
});

test("Saving the settings and moving the time zone raise no alert for use that was already there, and a later crossing does", async (t) => {
  const twin = await office(
    t,
    [
      // 8.5 h of 10 h, and $900 of $1,000.
      { project: SITE, start: at(3, "10:00"), end: at(3, "14:00") },
      { user: BEN, project: SITE, start: at(3, "15:00"), end: at(3, "19:30") },
      {
        project: APP,
        start: at(3, "20:00"),
        end: at(3, "23:00"),
        rate: 30_000,
      },
    ],
    false,
  );
  const { page, track, settled, configure, pass, plan, clock } = twin;
  // The hourly job sees the budgets, in UTC, before anyone saves the settings.
  await pass(HOUR);
  await configure();
  assert.match(await page(), /already over 80 % at setup/i);
  assert.deepEqual(await settled(), []);
  await configure({ timeZone: "Europe/Belgrade" });
  await configure();
  assert.deepEqual(await settled(), []);

  await track({ project: SITE, start: at(4, "10:00"), end: at(4, "12:00") });
  const crossed = ["1", "Site", "100 % of the time budget", "10.5 h of 10.0 h"];
  assert.deepEqual(
    (await settled()).map((cells) => cells.slice(0, 4)),
    [crossed],
  );
  // Another zone moves the start of the week, and all of the 10.5 h are in it. The alert is not raised again.
  await configure({ timeZone: "Europe/Belgrade" });
  assert.deepEqual(
    (await settled()).map((cells) => cells.slice(0, 4)),
    [crossed],
  );
  // 105 % is over a new threshold of 90 % and under one of 120 %.
  await configure({ thresholds: "50, 80, 90, 100, 120" });
  assert.equal((await settled()).length, 1);
  // Cut to 8 h, the same 10.5 h are 131 % and cross 120 %.
  const site = clock.state.projects.find(({ id }) => id === SITE);
  const { timeEstimate } = site as { timeEstimate?: object };
  plan(SITE, { timeEstimate: { ...timeEstimate, estimate: "PT8H" } });
  await pass(HOUR);
  assert.deepEqual(
    (await settled()).map((cells) => cells.slice(0, 4)),
    [["2", "Site", "120 % of the time budget", "10.5 h of 8.0 h"], crossed],
  );
});

test("Another time zone posts no alert again", async (t) => {
  const inbox = await receiver(t);
  const { track, settled, configure } = await office(t, [], {
    destination: inbox.url,
    secret: SECRET,
  });
  // 8.5 h of 10 h cross 50 % and 80 %.
  const work = { project: SITE, start: at(3, "10:00"), end: at(3, "18:30") };
  await track(work);
  assert.equal((await settled()).length, 2);
  for (const timeZone of ["Europe/Belgrade", "Asia/Tokyo", "America/New_York"])
    await configure({ timeZone, destination: inbox.url });
  assert.equal((await settled()).length, 2);
  assert.equal(inbox.received.length, 2);
});

test("A yearly reset that becomes monthly raises no alert for use that was already there", async (t) => {
  const month = { interval: "MONTHLY", dayOfMonth: 1, hour: 0 };
  const estimate = {
    active: true,
    type: "MANUAL",
    estimate: "PT10H",
    includeNonBillable: true,
  };
  const { plan, settled, configure, pass, page, track, used } = await office(
    t,
    // 9 h of 10 h since 1 November, and nothing before it in this year.
    [{ project: SITE, start: at(2, "10:00"), end: at(2, "19:00") }],
    false,
  );
  plan(SITE, {
    timeEstimate: { ...estimate, resetOption: "YEARLY" },
    estimateReset: { interval: "YEARLY", month: "JANUARY", dayOfMonth: 1 },
  });
  await configure();
  assert.match(await page(), /already over 80 % at setup/);
  plan(SITE, {
    timeEstimate: { ...estimate, resetOption: "MONTHLY" },
    estimateReset: month,
  });
  await pass(HOUR);
  assert.equal(await used("Site"), "9.0 h (90 %), already over 80 % at setup");
  assert.deepEqual(await settled(), []);
  // 9 h and 1 h make 100 %, the first crossing.
  await track({ project: SITE, start: at(4, "10:00"), end: at(4, "11:00") });
  assert.deepEqual(
    (await settled()).map(([, , threshold]) => threshold),
    ["100 % of the time budget"],
  );
});

test("Until a recompute ends, webhooks count a budget with the estimate, the reset and the zone of the last one", async (t) => {
  const estimate = { active: true, type: "MANUAL", includeNonBillable: true };
  const { clock, plan, configure, pass, track, used, settled } = await office(
    t,
    [
      // 24 h in October and 1 h in November.
      {
        project: SITE,
        start: "2026-10-05T10:00:00Z",
        end: "2026-10-06T10:00:00Z",
      },
      { project: SITE, start: at(3, "10:00"), end: at(3, "11:00") },
    ],
    false,
  );
  plan(SITE, {
    timeEstimate: { ...estimate, estimate: "PT100H", resetOption: "YEARLY" },
    estimateReset: { interval: "YEARLY", month: "JANUARY", dayOfMonth: 1 },
  });
  await configure();
  assert.equal(await used("Site"), "25.0 h (25 %)");
  // 10 h each month. The recompute reads the project and fails at the report.
  plan(SITE, {
    timeEstimate: { ...estimate, estimate: "PT10H", resetOption: "MONTHLY" },
    estimateReset: { interval: "MONTHLY", dayOfMonth: 1, hour: 0 },
  });
  const failure = {
    kind: "expired-token",
    caller: "addon",
    operation: "reports.detailed",
    remaining: 1000,
  } as const;
  clock.inject(failure);
  await pass(HOUR);
  await track({ project: SITE, start: at(4, "10:00"), end: at(4, "11:00") });
  assert.equal(await used("Site"), "26.0 h (26 %)");
  assert.deepEqual(await settled(), []);
  clock.clearFaults();
  await pass(HOUR);
  assert.equal(await used("Site"), "2.0 h (20 %)");
  assert.deepEqual(await settled(), []);

  // Another zone is saved and its recompute fails. 7 h more make 9 h of 10 h and cross 50 % and 80 % at once.
  clock.inject(failure);
  await configure({ timeZone: "America/Chicago" }, "failed");
  await track({ project: SITE, start: at(4, "11:00"), end: at(4, "18:00") });
  assert.equal(await used("Site"), "9.0 h (90 %)");
  assert.equal((await settled()).length, 2);
  clock.clearFaults();
  await pass(HOUR);
  assert.equal(await used("Site"), "9.0 h (90 %), already over 80 % at setup");
  assert.equal((await settled()).length, 2);
});

test("Another reset day raises no alert again for use that is in both weeks", async (t) => {
  const { plan, pass, track, used, settled, budgets } = await office(t);
  // 6 h of 10 h on Tuesday, in the week from Monday and in the week from Tuesday.
  await track({ project: SITE, start: at(3, "10:00"), end: at(3, "16:00") });
  assert.equal((await settled()).length, 1);
  plan(SITE, {
    estimateReset: { interval: "WEEKLY", dayOfWeek: "TUESDAY", hour: 0 },
  });
  await pass(HOUR);
  assert.equal((await budgets()).Site.at(2), "2026-11-03T05:00 UTC");
  assert.equal(await used("Site"), "6.0 h (60 %), already over 50 % at setup");
  assert.equal((await settled()).length, 1);
});

test("An edit whose entry Clockify does not show for a moment counts with its new hours", async (t) => {
  const { clock, track, edit, used } = await office(t);
  const work = { project: SITE, start: at(4, "08:00"), end: at(4, "10:00") };
  const id = await track(work);
  assert.equal(await used("Site"), "2.0 h (20 %)");
  clock.inject({
    kind: "not-visible",
    resource: "timeEntries",
    status: 404,
    caller: "addon",
    remaining: 4,
  });
  await edit(id, { ...work, end: at(4, "11:00") });
  assert.equal(clock.clearFaults(), 0, "The add-on did not meet the fault.");
  assert.equal(clock.events.at(-1)?.status, "SUCCEEDED");
  assert.equal(await used("Site"), "3.0 h (30 %)");
});

test("A threshold that is removed and comes back raises its next crossing", async (t) => {
  const { track, edit, settled, configure } = await office(t);
  const work = { project: SITE, start: at(4, "08:00"), end: at(4, "13:00") };
  const id = await track(work);
  assert.equal((await settled()).length, 1);
  await configure({ thresholds: "80" });
  await configure({ thresholds: "50, 80" });
  assert.equal((await settled()).length, 1);
  await edit(id, { ...work, end: at(4, "09:00") });
  await edit(id, work);
  assert.equal((await settled()).length, 2);
});

test("An edit back to an earlier value counts, and so does a second deletion", async (t) => {
  const { clock, track, edit, remove, used, settled } = await office(t);
  const work = { project: SITE, start: at(4, "08:00") };
  const id = await track({ ...work, end: at(4, "10:00") });
  for (const [end, shown] of [
    ["14:00", "6.0 h (60 %)"],
    ["09:00", "1.0 h (10 %)"],
    ["14:00", "6.0 h (60 %)"],
  ] as const) {
    await edit(id, { ...work, end: at(4, end) });
    assert.equal(await used("Site"), shown);
  }
  assert.equal((await settled()).length, 2);
  await remove(id);
  const deleted = clock.events.at(-1);
  assert.equal(deleted?.eventType, "TIME_ENTRY_DELETED");
  await clock.act("timeEntries.restore", { timeEntryId: id });
  // The deletion comes again, late. The entry exists.
  await clock.sendWebhook(
    "TIME_ENTRY_DELETED",
    JSON.parse(deleted.requestBody) as object,
  );
  assert.equal(await used("Site"), "6.0 h (60 %)");
  await remove(id);
  assert.equal(await used("Site"), "0.0 h (0 %)");
});

test("An entry over the end of a week counts in the week it starts in, and the new week arms every threshold", async (t) => {
  const { track, used, settled, pass, budgets, clock } = await office(t);
  await track({ project: SITE, start: at(4, "09:00"), end: at(4, "14:30") });
  // Sunday 23:00 to Monday 01:00 in New York, from last week into this one.
  await track({ project: SITE, start: at(2, "04:00"), end: at(2, "06:00") });
  assert.equal(await used("Site"), "5.5 h (55 %)");

  // Monday 9 November, 12:00 in New York. The first thing the add-on hears of the new week is Ben's crossing.
  t.mock.timers.setTime(Date.now() + 5 * 24 * HOUR);
  await clock.advance(5 * 24 * HOUR);
  await track({
    user: BEN,
    project: SITE,
    start: at(9, "05:00"),
    end: at(9, "10:00"),
  });
  const both = [
    ["2", "5.0 h of 10.0 h"],
    ["1", "5.5 h of 10.0 h"],
  ];
  const raised = async () =>
    (await settled()).map(([number, , , use]) => [number, use]);
  assert.deepEqual(await raised(), both);
  await pass(HOUR);
  assert.deepEqual((await budgets()).Site.slice(1, 3), [
    "5.0 h (50 %)",
    "2026-11-09T05:00 UTC",
  ]);
  assert.deepEqual(await raised(), both);
});

test("A running timer counts the time it has run so far, and the time it was stopped at after that", async (t) => {
  const { track, edit, used, settled } = await office(t);
  const timer = { project: DOCS, start: at(4, "15:30") };
  const id = await track(timer);
  assert.equal(await used("Docs"), "1.5 h (37 %)");
  assert.deepEqual(await settled(), []);
  t.mock.timers.setTime(Date.parse(at(4, "18:00")));
  await edit(id, { ...timer, end: at(4, "17:45") });
  assert.equal(await used("Docs"), "2.3 h (56 %)");
  assert.deepEqual(
    (await settled()).map(([, name, threshold]) => [name, threshold]),
    [["Docs", "50 % of the time budget"]],
  );
});

test("An edited, moved or deleted entry changes the budgets of the project it is on and was on", async (t) => {
  const { track, edit, remove, used, pass } = await office(t, [
    { user: BEN, project: SITE, start: at(3, "14:00"), end: at(3, "15:00") },
  ]);
  const work = { start: at(4, "10:00"), end: at(4, "12:00") };
  const id = await track({ project: SITE, ...work });
  assert.equal(await used("Site"), "3.0 h (30 %)");
  await edit(id, { project: SITE, ...work, end: at(4, "11:30") });
  assert.equal(await used("Site"), "2.5 h (25 %)");
  await edit(id, { project: DOCS, ...work, end: at(4, "11:30") });
  assert.equal(await used("Site"), "1.0 h (10 %)");
  assert.equal(await used("Docs"), "1.5 h (37 %)");
  await edit(id, {
    project: DOCS,
    ...work,
    end: at(4, "11:30"),
    billable: false,
  });
  assert.equal(await used("Docs"), "0.0 h (0 %)");
  await edit(id, { project: SITE, ...work });
  await remove(id);
  assert.equal(await used("Site"), "1.0 h (10 %)");
  // The hourly report agrees with what the webhooks left.
  await pass(HOUR);
  assert.equal(await used("Site"), "1.0 h (10 %)");
  assert.equal(await used("Docs"), "0.0 h (0 %)");
});

test("A repeated delivery counts once and raises no second alert, and a late delivery of an older version raises no alert", async (t) => {
  const { clock, track, edit, remove, used, settled } = await office(t);
  const work = { project: SITE, start: at(4, "08:00"), end: at(4, "14:00") };
  // Clockify fails while the add-on reads the 6 h entry, so its event comes again after the entry was cut to 1 h.
  const late = async (change: (id: string) => Promise<void>) => {
    clock.inject({ kind: "server-error", caller: "addon", remaining: 50 });
    const id = await track(work);
    assert.equal(clock.events.at(-1)?.status, "RETRYING");
    clock.clearFaults();
    await change(id);
    t.mock.timers.setTime(Date.now() + 61_000);
    await clock.advance(61_000);
    assert.equal(clock.events.at(-2)?.attempts.length, 2);
  };
  await late((id) => edit(id, { ...work, end: at(4, "09:00") }));
  assert.equal(await used("Site"), "1.0 h (10 %)");
  await late(remove);
  assert.equal(await used("Site"), "1.0 h (10 %)");
  assert.deepEqual(await settled(), []);

  await track({ ...work, user: BEN, end: at(4, "13:00") });
  const crossed = (await settled()).at(0);
  assert.equal(crossed?.[3], "6.0 h of 10.0 h");
  const event = clock.events.at(-1);
  assert.ok(event);
  const payload: unknown = JSON.parse(event.requestBody);
  const again = await clock.sendWebhook(event.eventType, payload);
  assert.equal(again.ok, true);
  assert.equal(await used("Site"), "6.0 h (60 %)");
  assert.equal((await settled()).length, 1);
});

test("The hourly recompute settles an entry that Clockify refused to show and a change whose event never came", async (t) => {
  const { clock, track, remove, used, settled, pass, wait } = await office(t);
  clock.inject({
    kind: "not-visible",
    resource: "timeEntries",
    status: 400,
    caller: "addon",
    remaining: 100,
  });
  const work = { project: SITE, start: at(4, "08:00"), end: at(4, "14:00") };
  const id = await track(work);
  assert.equal(clock.events.at(-1)?.status, "RETRYING");
  // Clockify sends the event again a minute later. An entry that it still does not show counts as deleted.
  await wait(60_000);
  assert.equal(clock.events.at(-1)?.status, "SUCCEEDED");
  assert.equal(await used("Site"), "0.0 h (0 %)");
  clock.clearFaults();
  await pass(HOUR);
  assert.equal(await used("Site"), "6.0 h (60 %)");
  assert.equal((await settled()).length, 1);

  await remove(id);
  assert.equal(await used("Site"), "0.0 h (0 %)");
  await clock.act("timeEntries.restore", { timeEntryId: id });
  assert.equal(await used("Site"), "6.0 h (60 %)");
  assert.equal((await settled()).length, 2);

  // Deleted in Clockify, and the event is lost.
  clock.state.entries.splice(0);
  await pass(HOUR);
  assert.equal(await used("Site"), "0.0 h (0 %)");
});

test("A money budget waits for the hourly recompute, which raises its alert once", async (t) => {
  const { track, used, settled, pass, clock } = await office(t, [
    { project: APP, start: at(3, "14:00"), end: at(3, "18:00"), rate: 10_000 },
  ]);
  assert.equal(await used("App"), "$400.00 (40 %)");
  const id = await track({
    user: BEN,
    project: APP,
    start: at(4, "08:00"),
    end: at(4, "10:30"),
  });
  // Ben's rate is $60: 2.5 h make $150.
  const { entries } = clock.state;
  const index = entries.findIndex((entry) => entry.id === id);
  const rate = { hourlyRate: { amount: 6_000, currency: "USD" } };
  entries[index] = { ...entries[index], ...rate } as never;
  assert.equal(await used("App"), "$400.00 (40 %)");
  assert.deepEqual(await settled(), []);
  await pass(HOUR);
  await pass(HOUR);
  assert.equal(await used("App"), "$550.00 (55 %)");
  assert.deepEqual(
    (await settled()).map((cells) => cells.slice(1, 4)),
    [["App", "50 % of the money budget", "$550.00 of $1,000.00"]],
  );
});

test("A money budget counts the time of today in its own zone, where the day can begin before the day in UTC", async (t) => {
  // 15:30 in UTC is half past midnight in Tokyo, on the day after.
  const { used } = await office(
    t,
    [
      {
        project: APP,
        start: at(4, "15:30"),
        end: at(4, "16:30"),
        rate: 10_000,
      },
    ],
    { timeZone: "Asia/Tokyo" },
  );
  assert.equal(await used("App"), "$100.00 (10 %)");
});

test("An alert that the receiver refuses or may have received is never sent again", async (t) => {
  const inbox = receiver(t);
  const { track, settled, pass } = await office(t, [], {
    destination: inbox.url,
    secret: SECRET,
  });
  inbox.answer.status = 503;
  await track({ project: SITE, start: at(4, "08:00"), end: at(4, "13:00") });
  const uncertain = (await settled()).at(0)?.[5];
  inbox.answer.status = 422;
  await track({ project: DOCS, start: at(4, "14:00"), end: at(4, "16:00") });
  const refused = (await settled()).at(0)?.[5];
  assert.match(String(uncertain), /without a confirmation/i);
  assert.match(String(refused), /not delivered/i);
  inbox.answer.status = 204;
  await pass(HOUR);
  await pass(HOUR);
  assert.equal((await settled()).length, 2);
  assert.equal(inbox.received.length, 2);
});

test("Only admins see the alerts, save the settings and acknowledge, and a stranger gets nothing", async (t) => {
  const { clock, call, anonymous, track, settled, page } = await office(t);
  await track({ project: SITE, start: at(4, "08:00"), end: at(4, "13:00") });
  assert.equal((await settled()).at(0)?.[6], "No");
  const [, value] = /name="alerts"[^>]* value="([^"]+)"/.exec(await page())!;
  const acknowledge = { method: "POST", body: { alerts: [value] } } as const;
  for (const path of ["/components/alerts", "/settings"])
    assert.equal(
      (await clock.sendComponent(path, { role: "member" })).status,
      403,
    );
  for (const action of ["configure", "acknowledge", "recompute"]) {
    const path = "/actions/" + action;
    const member = await call(path, { ...acknowledge, role: "member" });
    assert.equal(member.status, 403, path);
    assert.equal((await anonymous(path, { method: "POST" })).status, 401);
  }
  assert.equal((await settled()).at(0)?.[6], "No");
  const admin = await call("/actions/acknowledge", {
    ...acknowledge,
    role: "admin",
  });
  assert.equal(admin.status, 200);
  assert.notEqual((await settled()).at(0)?.[6], "No");
});

test("The settings never show the secret, keep it when the field is empty and take only public https addresses", async (t) => {
  const inbox = receiver(t);
  const { save, configure, page, track, settled } = await office(t, [], false);
  const refused = async (fields: Readonly<Record<string, string>>) => {
    const { status, body } = await save(fields);
    assert.equal(status, 400, JSON.stringify(fields));
    return Object.keys((body as { errors: object }).errors);
  };
  assert.deepEqual(await refused({ destination: inbox.url }), ["secret"]);
  for (const destination of [
    "http://example.com/alerts",
    "https://10.0.0.8/alerts",
    "https://localhost/alerts",
  ])
    assert.deepEqual(await refused({ destination, secret: SECRET }), [
      "destination",
    ]);
  await configure({ destination: inbox.url, secret: SECRET });
  assert.ok(!(await page("/settings")).includes(SECRET));
  assert.match(await page("/settings"), /Status: set/);
  // Without its URL and with an empty field the secret stays, so the URL can come back alone.
  await configure();
  await configure({ destination: inbox.url });
  await track({ project: SITE, start: at(4, "08:00"), end: at(4, "13:00") });
  await settled();
  const post = inbox.received.at(0);
  const mac = createHmac("sha256", SECRET);
  mac.update(`${Date.parse(NOW) / 1000}.${post?.body}`);
  assert.ok(
    String(post?.headers["x-budget-alerts-signature"]).endsWith(
      mac.digest("hex"),
    ),
  );
  await configure({ "secret:clear": "true" });
  assert.match(await page("/settings"), /Status: not set/);
  assert.deepEqual(await refused({ destination: inbox.url }), ["secret"]);
});

test("An entry that comes back to an earlier length, or is deleted, restored and deleted, counts as Clockify has it", async (t) => {
  const { clock, track, edit, remove, used } = await office(t);
  const length = (hours: number) => ({
    project: SITE,
    start: at(4, "08:00"),
    end: at(4, `${String(8 + hours).padStart(2, "0")}:00`),
  });
  const id = await track(length(3));
  for (const hours of [1, 2, 1, 2, 1]) {
    await edit(id, length(hours));
    assert.equal(await used("Site"), `${hours}.0 h (${hours}0 %)`);
  }
  for (let round = 0; round < 2; round++) {
    await remove(id);
    assert.equal(await used("Site"), "0.0 h (0 %)");
    await clock.act("timeEntries.restore", { timeEntryId: id });
    assert.equal(await used("Site"), "1.0 h (10 %)");
  }
  await remove(id);
  assert.equal(await used("Site"), "0.0 h (0 %)");
});

/** The week that ends on Monday 9 November at midnight in New York, as an alert names it that is raised after its end. */
const WEEK = "from 2026-11-02T05:00 UTC to 2026-11-09T05:00 UTC";
/** The project, the threshold and the use of each alert, newest first. */
const told = (alerts: readonly string[][]) =>
  alerts.map((cells) => cells.slice(1, 4));

test("Time that is saved after its week has ended raises the alerts of that week, each once", async (t) => {
  const inbox = receiver(t);
  const { track, until, budgets, settled } = await office(t, [], {
    destination: inbox.url,
    secret: SECRET,
  });
  await until(9, "04:10");
  await until(9, "05:10");
  // On Monday Ana enters the 9 h of her Sunday. They are 90 % of last week, and nothing of the new one.
  await track({ project: SITE, start: at(8, "14:00"), end: at(8, "23:00") });
  await until(9, "06:10");
  const sunday = [
    ["Site", "80 % of the time budget", `9.0 h of 10.0 h, ${WEEK}`],
    ["Site", "50 % of the time budget", `9.0 h of 10.0 h, ${WEEK}`],
  ];
  assert.deepEqual(told(await settled()), sunday);
  assert.deepEqual((await budgets()).Site.slice(1, 3), [
    "0.0 h (0 %)",
    "2026-11-09T05:00 UTC",
  ]);

  // Monday's 5 h are half of the new week, and another hour of Sunday fills the old one.
  await until(9, "17:00");
  await track({ project: SITE, start: at(9, "11:00"), end: at(9, "16:00") });
  await track({ project: SITE, start: at(8, "23:00"), end: at(9, "00:00") });
  await until(9, "18:00");
  const all = [
    ["Site", "100 % of the time budget", `10.0 h of 10.0 h, ${WEEK}`],
    ["Site", "50 % of the time budget", "5.0 h of 10.0 h"],
    ...sunday,
  ];
  assert.deepEqual(told(await settled()), all);
  await until(9, "19:00");
  await until(9, "20:00");
  assert.deepEqual(told(await settled()), all);
  assert.deepEqual(
    inbox.received.map(({ body }) => {
      const { threshold, periodStart, periodEnd } = JSON.parse(body) as Record<
        string,
        unknown
      >;
      return [threshold, periodStart, periodEnd];
    }),
    [
      [50, "2026-11-02T05:00:00.000Z", "2026-11-09T05:00:00.000Z"],
      [80, "2026-11-02T05:00:00.000Z", "2026-11-09T05:00:00.000Z"],
      [50, "2026-11-09T05:00:00.000Z", "2026-11-16T05:00:00.000Z"],
      [100, "2026-11-02T05:00:00.000Z", "2026-11-09T05:00:00.000Z"],
    ],
  );
});

test("Money that is earned after the last recompute of its week raises the alerts of that week at the next one", async (t) => {
  const { plan, pass, until, track, wait, budgets, settled } = await office(t);
  // $1,000 each week from Monday, and an hour of App earns $900.
  plan(APP, {
    hourlyRate: { amount: 90_000, currency: "USD" },
    budgetEstimate: {
      active: true,
      type: "MANUAL",
      estimate: 100_000,
      includeExpenses: false,
      resetOption: "WEEKLY",
    },
    estimateReset: { interval: "WEEKLY", dayOfWeek: "MONDAY", hour: 0 },
  });
  await pass(HOUR);
  await until(9, "04:01");
  await wait(600_000);
  await track({ project: APP, start: at(9, "02:00"), end: at(9, "03:00") });
  assert.deepEqual(await settled(), []);
  await until(9, "05:01");
  const sunday = [
    ["App", "80 % of the money budget", `$900.00 of $1,000.00, ${WEEK}`],
    ["App", "50 % of the money budget", `$900.00 of $1,000.00, ${WEEK}`],
  ];
  assert.deepEqual(told(await settled()), sunday);
  // Without an amount in the new week, the report names no currency.
  assert.deepEqual((await budgets()).App.slice(1, 3), [
    "0.00 (0 %)",
    "2026-11-09T05:00 UTC",
  ]);
  // An hour that runs over the end of last week is entered in the new one. It counts where it starts.
  await wait(600_000);
  await track({ project: APP, start: at(9, "04:30"), end: at(9, "05:30") });
  await until(9, "06:01");
  const all = [
    ["App", "100 % of the money budget", `$1,800.00 of $1,000.00, ${WEEK}`],
    ...sunday,
  ];
  assert.deepEqual(told(await settled()), all);
  await until(9, "07:01");
  assert.deepEqual(told(await settled()), all);
  assert.equal((await budgets()).App.at(1), "0.00 (0 %)");
});

for (const [first, monday] of [
  ["the recompute", "0.0 h (0 %)"],
  ["an event", "0.1 h (1 %)"],
] as const)
  test(`An entry that was planned for the last hour of a week raises its alert, when ${first} comes first in the new one`, async (t) => {
    const { track, wait, until, budgets, settled } = await office(t);
    // Planned on Wednesday: 5 h on Sunday from 23:30 in New York. No event comes when they start.
    await track({ project: SITE, start: at(9, "04:30"), end: at(9, "09:30") });
    await until(9, "04:01");
    assert.deepEqual((await budgets()).Site.slice(1, 3), [
      "0.0 h (0 %)",
      "2026-11-02T05:00 UTC",
    ]);
    if (first === "an event") {
      await wait(Date.parse(at(9, "05:00")) - Date.now());
      await track({
        project: SITE,
        start: at(9, "05:00"),
        end: at(9, "05:06"),
      });
      assert.deepEqual(await settled(), []);
    }
    await until(9, "05:07");
    assert.deepEqual(told(await settled()), [
      ["Site", "50 % of the time budget", `5.0 h of 10.0 h, ${WEEK}`],
    ]);
    assert.deepEqual((await budgets()).Site.slice(1, 3), [
      monday,
      "2026-11-09T05:00 UTC",
    ]);
  });

test("Work that is planned for later today counts in no budget before it starts", async (t) => {
  const inbox = receiver(t);
  const o = await office(
    t,
    [{ project: APP, start: at(4, "14:00"), end: at(4, "15:00"), rate: 30000 }],
    { destination: inbox.url, secret: SECRET },
  );
  o.plan(APP, { hourlyRate: { amount: 30000, currency: "USD" } });
  // 18:00 to 21:00 in New York.
  await o.track({ project: APP, start: at(4, "23:00"), end: at(5, "02:00") });
  await o.pass(HOUR);
  assert.equal(await o.used("App"), "$300.00 (30 %)");
  assert.deepEqual(await o.settled(), []);
  assert.equal(inbox.received.length, 0);
  await o.until(4, "23:05");
  assert.equal(await o.used("App"), "$1,200.00 (120 %)");
  assert.equal((await o.settled()).length, 3);
});

test("The tab says when the last recompute was, and that none succeeds", async (t) => {
  let down = false;
  const o = await office(
    t,
    [{ project: SITE, start: at(4, "14:00"), end: at(4, "15:00") }],
    {},
    (request, next) =>
      down && request.url.includes("/reports/")
        ? Promise.resolve(Response.json({ message: "down" }, { status: 500 }))
        : next(request),
  );
  assert.match(await o.page(), /Last recompute: 2026-11-04T17:00 UTC\./);
  down = true;
  await o.until(4, "18:00");
  assert.doesNotMatch(await o.page(), /No recompute succeeded/);
  await o.until(11, "17:00");
  const page = await o.page();
  assert.match(page, /Last recompute: 2026-11-04T17:00 UTC\./);
  assert.match(page, /No recompute succeeded in the last two hours/);
  assert.doesNotMatch(page, /Budgets in their current period/);
  down = false;
  // The repeated requests took about a minute, by a random time. From here the page shows the same time in each run.
  await o.clock.advance(Date.parse(at(11, "17:05")) - o.clock.now());
  await o.pass(HOUR);
  const again = await o.page();
  assert.match(again, /Last recompute: 2026-11-11T18:05 UTC\./);
  assert.doesNotMatch(again, /No recompute succeeded/);
  assert.equal(await o.used("Site"), "0.0 h (0 %)");
});

test("A timer that runs over the end of its week counts in it at each recompute", async (t) => {
  const { track, until, budgets, settled } = await office(t);
  await until(9, "04:01");
  await track({ project: SITE, start: at(9, "04:00") });
  await until(9, "05:01");
  assert.deepEqual(await settled(), []);
  await until(9, "09:01");
  assert.deepEqual(told(await settled()), [
    ["Site", "50 % of the time budget", `5.0 h of 10.0 h, ${WEEK}`],
  ]);
  assert.equal((await budgets()).Site.at(1), "0.0 h (0 %)");
});

test("The recompute raises the alert of an ended week for time whose event never came", async (t) => {
  const { clock, track, until, settled } = await office(t);
  const work = { project: SITE, start: at(4, "08:00"), end: at(4, "12:00") };
  const id = await track(work);
  await until(9, "05:10");
  await until(9, "06:10");
  // On Monday Ana corrects Wednesday to 6 h in Clockify, and the event is lost.
  const { entries } = clock.state;
  const index = entries.findIndex((entry) => entry.id === id);
  const timeInterval = { start: work.start, end: at(4, "14:00") };
  entries[index] = { ...entries[index], timeInterval } as never;
  assert.deepEqual(await settled(), []);
  await until(9, "07:10");
  assert.deepEqual(told(await settled()), [
    ["Site", "50 % of the time budget", `6.0 h of 10.0 h, ${WEEK}`],
  ]);
});

test("Time of a week that ended before the add-on saw it, and a new threshold, raise no alert for use that was already there", async (t) => {
  const { track, configure, pass, until, settled } = await office(t, [
    // 9 h in the week before the installation.
    {
      project: SITE,
      start: "2026-10-27T10:00:00Z",
      end: "2026-10-27T19:00:00Z",
    },
  ]);
  const october = (start: string, end: string) =>
    track({
      project: SITE,
      start: `2026-10-28T${start}:00Z`,
      end: `2026-10-28T${end}:00Z`,
    });
  await october("10:00", "10:30");
  await pass(HOUR);
  assert.deepEqual(await settled(), []);
  // 9.5 h and half an hour more are 100 %, the first crossing that the add-on sees.
  await october("11:00", "11:30");
  await pass(HOUR);
  const full = [
    "Site",
    "100 % of the time budget",
    "10.0 h of 10.0 h, from 2026-10-26T04:00 UTC to 2026-11-02T05:00 UTC",
  ];
  assert.deepEqual(told(await settled()), [full]);

  // Last week has 9 h, and so has this one when the admin adds a threshold of 85 %.
  await track({ project: SITE, start: at(4, "05:00"), end: at(4, "14:00") });
  await until(9, "17:00");
  await track({ project: SITE, start: at(9, "05:00"), end: at(9, "14:00") });
  const before = told(await settled());
  assert.equal(before.length, 5);
  await track({ project: SITE, start: at(4, "14:00"), end: at(4, "14:01") });
  await configure({ thresholds: "50, 80, 85, 100" });
  assert.deepEqual(told(await settled()), before);
});
