// Written from the README and the pages, before the handlers were read. Reading them added two cases: a change back to
// an earlier version, and a project that leaves its client. Each expected number is worked out by hand from the entries
// in the test, not with the code of the add-on.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  APP as LAB_APP,
  CLIENT,
  entry as labEntry,
  lab,
  SITE as LAB_SITE,
} from "./lab.js";
import { startTwin } from "./twin.js";

const ACME = "00000000000000000000c001";
const SITE = "00000000000000000000a001";
const APP = "00000000000000000000a002";
const INTERNAL = "00000000000000000000a003";
/** The emulator's own people: the owner, who installs the add-on, and a second member. */
const ANA = "000000000000000000000002";
const BEN = "0000000000000000000000b2";
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** Wednesday noon in UTC. */
const WEDNESDAY = "2026-11-18T12:00:00Z";

const project = (id: string, name: string, clientId: string) => ({
  id,
  name,
  clientId,
  billable: true,
  public: true,
  archived: false,
  color: "#03a9f4",
  template: false,
});

/** An entry as Clockify keeps it. The rate is in cents per hour. */
function entry(
  id: number,
  userId: string,
  projectId: string | null,
  start: string,
  end: string,
  rate = 0,
) {
  return {
    id: id.toString(16).padStart(24, "e"),
    userId,
    projectId,
    description: "",
    billable: true,
    type: "REGULAR",
    isLocked: false,
    hourlyRate: { amount: rate, currency: "USD" },
    costRate: { amount: 0, currency: "USD" },
    timeInterval: { start, end },
  };
}
type Entry = ReturnType<typeof entry>;

const text = (html: string) => html.replaceAll(/<[^>]*>/g, "").trim();
/** Read the page's table as a person does: one record for each row, with the column titles as keys. */
function table(html: string) {
  const cells = (row: string) =>
    [...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/gs)].map(([, cell = ""]) =>
      text(cell),
    );
  const [head = [], ...rows] = [...html.matchAll(/<tr>(.*?)<\/tr>/gs)].map(
    ([, row = ""]) => cells(row),
  );
  return new Map(
    rows.map((row) => [
      row[0],
      Object.fromEntries(head.map((title, at) => [title, row[at]])),
    ]),
  );
}

/** Install the add-on in a workspace with client Acme, its two projects, an internal project and two people. */
async function workspace(
  t: TestContext,
  now: string,
  seeded: readonly Entry[] = [],
) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
  const twin = await startTwin(t, {
    now,
    rateLimit: false,
    seed: {
      clients: [{ id: ACME, name: "Acme" }],
      projects: [
        project(SITE, "Site", ACME),
        project(APP, "App", ACME),
        project(INTERNAL, "Internal", ""),
      ],
      entries: seeded,
    },
  });
  const { clock, app } = twin;
  const jobs = app.jobs.forInstallation(
    { workspaceId: clock.workspaceId, addonId: clock.addonId },
    () => Promise.reject(new Error("A status read needs no Clockify client.")),
  );
  const entries = `${clock.backendUrl}/workspaces/${clock.workspaceId}/time-entries`;

  async function finished(subjectId: string) {
    for (let poll = 0; poll < 500; poll++) {
      const subject = await jobs.status(subjectId);
      if (subject && subject.status !== "running")
        return assert.equal(subject.state, "succeeded");
      await delay(5);
    }
    assert.fail("The reconciliation did not end.");
  }
  /** Let time pass for Clockify and for the add-on. */
  async function pass(ms: number) {
    t.mock.timers.tick(ms);
    await clock.advance(ms);
  }
  /** Change an entry in Clockify as one person. Clockify sends the webhooks, then a second passes. */
  async function change(
    person: string,
    method: string,
    path = "",
    body?: unknown,
  ) {
    const { fetch } = clock.asUser(person, { settings: clock.settings });
    const response = await fetch(entries + path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const answer = await response.text();
    assert.ok(response.ok, `${method} ${path} ${response.status} ${answer}`);
    await pass(SECOND);
    return answer ? (JSON.parse(answer) as { id: string }).id : "";
  }
  return {
    ...twin,
    pass,
    change,
    track: (
      person: string,
      projectId: string | null,
      start: string,
      end?: string,
    ) => change(person, "POST", "", { start, end, projectId, billable: false }),
    async save(retainer: Readonly<Record<string, unknown>>) {
      const { status, body } = await twin.call("/actions/save", {
        method: "POST",
        body: {
          target: "project",
          id: SITE,
          hours: 10,
          period: "month",
          days: 30,
          startDay: "2026-11-01",
          timeZone: "UTC",
          rollover: "none",
          ...retainer,
        },
      });
      assert.equal(status, 200, JSON.stringify(body));
      await finished(body.reconcile.subjectId);
    },
    async reconcile() {
      const { body } = await twin.call("/actions/reconcile", {
        method: "POST",
        body: {},
      });
      assert.equal(body.status, "started");
      await finished(body.subjectId);
    },
    /** Run what is due on the hourly timer, to its end. */
    async timer() {
      const outcomes = await app.runSchedules();
      for (const outcome of outcomes)
        if (outcome.status === "started") await finished(outcome.job);
      return outcomes.map(({ status }) => status);
    },
    async row(name: string) {
      const page = await clock.sendComponent("/components/retainers");
      assert.equal(page.status, 200);
      const row = table(await page.text()).get(name);
      assert.ok(row, "The Retainers tab has no row " + name);
      return row;
    },
    /** Change what Clockify holds with no webhook, as when a delivery is lost. */
    silently(id: string, next?: Entry) {
      const held = clock.state.entries as unknown as Entry[];
      const at = held.findIndex((one) => one.id === id);
      if (at >= 0) held.splice(at, 1);
      if (next) held.push({ ...next, workspaceId: clock.workspaceId } as Entry);
    },
    /** The last delivery of an event, as Clockify sent it. */
    sent(event: string) {
      const delivery = clock.events
        .filter(({ eventType }) => eventType === event)
        .at(-1);
      assert.ok(delivery, "Clockify sent no " + event);
      return delivery;
    },
  };
}

type Lab = Awaited<ReturnType<typeof lab>>;

/** Hold Clockify's answer to the first request whose address matches, after Clockify has made it. */
function hold(address: RegExp) {
  let reading = () => {};
  const sent = new Promise<void>((resolve) => (reading = resolve));
  // Fail the test when the add-on does not send the request, instead of waiting without an end.
  const read = Promise.race([
    sent,
    delay(10 * SECOND, undefined, { ref: false }).then(() => {
      throw new Error("The add-on did not send the request.");
    }),
  ]);
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = false;
  const transport =
    (clock: Lab["clock"]): typeof fetch =>
    async (input, init) => {
      const request = new Request(input, init);
      const answer = await clock.fetch(request);
      if (!held && address.test(request.url)) {
        held = true;
        reading();
        await released;
      }
      return answer;
    };
  return { transport, read, release: () => release() };
}

/** The seconds that the lab's only retainer has used. */
async function clientSeconds(it: Lab) {
  const [acme] = await it.totals();
  assert.ok(acme?.kind === "active");
  return acme.used;
}

/** Take a project from its client in Clockify. No event says so. */
function leaveClient(it: Lab, projectId: string) {
  const project = it.clock.state.projects.find(({ id }) => id === projectId);
  assert.ok(project);
  Object.assign(project, { clientId: "", clientName: "" });
}

test("a client retainer counts every person on every project of the client, and a project retainer only its own", async (t) => {
  const { save, row } = await workspace(t, WEDNESDAY, [
    entry(1, ANA, SITE, "2026-11-03T09:00:00Z", "2026-11-03T11:00:00Z", 5000),
    entry(2, BEN, SITE, "2026-11-04T09:00:00Z", "2026-11-04T10:30:00Z", 3000),
    entry(3, BEN, APP, "2026-11-05T09:00:00Z", "2026-11-05T12:00:00Z", 5000),
    entry(4, ANA, INTERNAL, "2026-11-06T09:00:00Z", "2026-11-06T13:00:00Z"),
    entry(5, ANA, null, "2026-11-09T09:00:00Z", "2026-11-09T10:00:00Z"),
    entry(6, ANA, SITE, "2026-10-20T09:00:00Z", "2026-10-20T14:00:00Z", 5000),
  ]);
  await save({
    target: "client",
    id: ACME,
    hours: 40,
    amount: "1000.00",
    currency: "USD",
  });
  await save({});
  // November: 2 h + 1.5 h on Site, 3 h on App. 2 × $50 + 1.5 × $30 + 3 × $50 = $295.
  const client = await row("Acme (client)");
  assert.equal(client.Used, "6.5 h of 40.0 h");
  assert.equal(client.Amount, "$295.00 of $1,000.00");
  assert.equal((await row("Site (project)")).Used, "3.5 h of 10.0 h");
});

test("a new period shows no amount of the period before, and an upcoming one shows its budget", async (t) => {
  // Half an hour before December. 5 h at $100 in November.
  const { save, pass, reconcile, row } = await workspace(
    t,
    "2026-11-30T23:30:00Z",
    [
      entry(
        1,
        ANA,
        SITE,
        "2026-11-10T09:00:00Z",
        "2026-11-10T14:00:00Z",
        10_000,
      ),
    ],
  );
  const amount = { amount: "1000.00", currency: "USD" };
  await save(amount);
  await save({ ...amount, id: APP, startDay: "2027-01-01" });
  const november = await row("Site (project)");
  assert.equal(november.Period, "2026-11-01 to 2026-11-30 (UTC)");
  assert.equal(november.Amount, "$500.00 of $1,000.00");
  await pass(HOUR);
  const december = await row("Site (project)");
  assert.equal(december.Period, "2026-12-01 to 2026-12-31 (UTC)");
  assert.equal(december.Used, "0.0 h of 10.0 h");
  assert.equal(
    december.Amount,
    "$1,000.00 budget. Used amount after the next reconciliation.",
  );
  await reconcile();
  assert.equal((await row("Site (project)")).Amount, "$0.00 of $1,000.00");
  assert.equal((await row("App (project)")).Amount, "$1,000.00 budget.");
});

test("the pace compares the hours used with the working days that have passed", async (t) => {
  // Noon in New York on Wednesday the 18th. November 2026 has 21 working days, and 12.5 of them have passed.
  const { save, track, row } = await workspace(t, "2026-11-18T17:00:00Z");
  await save({ hours: 42, timeZone: "America/New_York" });
  await track(ANA, SITE, "2026-11-10T13:00:00Z", "2026-11-10T23:00:00Z");
  await track(BEN, SITE, "2026-11-11T13:00:00Z", "2026-11-11T23:00:00Z");
  const within = await row("Site (project)");
  assert.equal(within.Used, "20.0 h of 42.0 h");
  assert.equal(within["Expected by now"], "25.0 h"); // 42 / 21 × 12.5
  assert.equal(within.Projected, "33.6 h"); // 20 / 12.5 × 21
  assert.match(within.Status ?? "", /^Within budget/);
  await track(BEN, SITE, "2026-11-12T13:00:00Z", "2026-11-12T23:00:00Z");
  const over = await row("Site (project)");
  assert.equal(over.Projected, "50.4 h"); // 30 / 12.5 × 21
  assert.ok(over.Status);
  assert.doesNotMatch(over.Status, /^Within budget/);
});

test("an entry across midnight counts whole in the week where it starts, in the retainer's time zone", async (t) => {
  // Saturday 22:00 in New York. The workspace week starts on Sunday, so this one ends in two hours, at 05:00 UTC.
  const { save, track, change, pass, row } = await workspace(
    t,
    "2026-11-22T03:00:00Z",
  );
  await save({
    period: "week",
    startDay: "2026-11-15",
    timeZone: "America/New_York",
    rollover: "carry",
  });
  // Saturday 22:30 to Sunday 00:30: the week before.
  await track(ANA, SITE, "2026-11-15T03:30:00Z", "2026-11-15T05:30:00Z");
  // Tuesday 23:00 to Wednesday 01:00: this week, 2 h.
  await track(BEN, SITE, "2026-11-18T04:00:00Z", "2026-11-18T06:00:00Z");
  // Saturday 20:00 to 21:30: this week, though Sunday in UTC, 1.5 h.
  await track(ANA, SITE, "2026-11-22T01:00:00Z", "2026-11-22T02:30:00Z");
  const before = await row("Site (project)");
  assert.equal(before.Used, "3.5 h of 10.0 h");
  assert.equal(before.Period, "2026-11-15 to 2026-11-21 (America/New_York)");
  // A timer from Saturday 22:00 to Sunday 00:30 is 2.5 h of the old week.
  await track(BEN, SITE, "2026-11-22T03:00:00Z");
  await pass(2.5 * HOUR);
  await change(BEN, "PATCH", "/../user/" + BEN + "/time-entries", {
    end: "2026-11-22T05:30:00Z",
  });
  const after = await row("Site (project)");
  assert.equal(after.Period, "2026-11-22 to 2026-11-28 (America/New_York)");
  assert.equal(after["Carried over"], "4.0 h"); // 10 - 3.5 - 2.5
  assert.equal(after.Used, "0.0 h of 14.0 h");
});

test("carry adds what the previous month left, also for time tracked before the installation", async (t) => {
  // In Kolkata, November starts on 31 October at 18:30 UTC.
  const { save, row } = await workspace(t, WEDNESDAY, [
    entry(1, ANA, SITE, "2026-10-12T06:00:00Z", "2026-10-12T10:00:00Z"),
    entry(2, BEN, SITE, "2026-10-31T17:00:00Z", "2026-10-31T18:00:00Z"),
    entry(3, BEN, SITE, "2026-10-31T19:00:00Z", "2026-10-31T20:00:00Z"),
  ]);
  await save({
    startDay: "2026-10-01",
    timeZone: "Asia/Kolkata",
    rollover: "carry",
  });
  // October used 4 h + 1 h of its 10 h. The last entry is on 1 November, 00:30 to 01:30.
  const { Used, "Carried over": carried } = await row("Site (project)");
  assert.equal(carried, "5.0 h");
  assert.equal(Used, "1.0 h of 15.0 h");
});

test("a running timer counts until now, and its stop fixes the hours", async (t) => {
  const { save, track, change, pass, row } = await workspace(t, WEDNESDAY);
  await save({});
  await track(ANA, SITE, "2026-11-17T09:00:00Z", "2026-11-17T10:00:00Z");
  await track(BEN, SITE, "2026-11-18T10:00:00Z");
  assert.equal((await row("Site (project)")).Used, "3.0 h of 10.0 h");
  await pass(HOUR);
  assert.equal((await row("Site (project)")).Used, "4.0 h of 10.0 h");
  await change(BEN, "PATCH", "/../user/" + BEN + "/time-entries", {
    end: "2026-11-18T13:00:00Z",
  });
  await pass(5 * HOUR);
  assert.equal((await row("Site (project)")).Used, "4.0 h of 10.0 h");
});

test("a split entry counts as its two parts, so a part that moves to another project leaves the first", async (t) => {
  const { clock, save, track, change, pass, row } = await workspace(
    t,
    WEDNESDAY,
  );
  await save({});
  await save({ id: APP });
  const start = "2026-11-16T09:00:00Z";
  const timeEntryId = await track(ANA, SITE, start, "2026-11-16T13:00:00Z");
  const at = "2026-11-16T10:00:00Z";
  const { record } = await clock.act("timeEntries.split", { timeEntryId, at });
  const [, second] = record as Entry[];
  await pass(SECOND);
  assert.equal((await row("Site (project)")).Used, "4.0 h of 10.0 h");
  await change(ANA, "PUT", "/" + second!.id, {
    start: at,
    end: "2026-11-16T13:00:00Z",
    projectId: APP,
    billable: false,
  });
  // One hour before the cut stays on Site, three hours after it are on App.
  assert.equal((await row("Site (project)")).Used, "1.0 h of 10.0 h");
  assert.equal((await row("App (project)")).Used, "3.0 h of 10.0 h");
});

test("a retainer can have half an hour in its hours", async (t) => {
  const { save, track, row } = await workspace(t, WEDNESDAY);
  await save({ hours: 7.5 });
  await track(ANA, SITE, "2026-11-17T09:00:00Z", "2026-11-17T10:00:00Z");
  assert.equal((await row("Site (project)")).Used, "1.0 h of 7.5 h");
});

test("each edit, move, deletion and restore changes the totals at once, also back to an earlier version", async (t) => {
  const { clock, save, track, change, pass, row } = await workspace(
    t,
    WEDNESDAY,
  );
  await save({});
  await save({ id: APP });
  const used = async () => [
    (await row("Site (project)")).Used,
    (await row("App (project)")).Used,
  ];
  const start = "2026-11-16T09:00:00Z";
  const id = await track(ANA, SITE, start, "2026-11-16T11:00:00Z");
  await track(BEN, SITE, "2026-11-17T09:00:00Z", "2026-11-17T10:00:00Z");
  const edit = (projectId: string, end: string) =>
    change(ANA, "PUT", "/" + id, { start, end, projectId, billable: false });
  // Ben's hour stays on Site. Ana's entry has 2 h, then 4.5 h, then 4.5 h on App. In the second round Clockify sends
  // the same bodies again, because the entry returns to the same versions.
  for (const round of ["first", "second"]) {
    assert.deepEqual(
      await used(),
      ["3.0 h of 10.0 h", "0.0 h of 10.0 h"],
      round,
    );
    await edit(SITE, "2026-11-16T13:30:00Z");
    assert.deepEqual(
      await used(),
      ["5.5 h of 10.0 h", "0.0 h of 10.0 h"],
      round,
    );
    await edit(APP, "2026-11-16T13:30:00Z");
    assert.deepEqual(
      await used(),
      ["1.0 h of 10.0 h", "4.5 h of 10.0 h"],
      round,
    );
    await change(ANA, "DELETE", "/" + id);
    assert.deepEqual(
      await used(),
      ["1.0 h of 10.0 h", "0.0 h of 10.0 h"],
      round,
    );
    await clock.act("timeEntries.restore", { timeEntryId: id });
    await pass(SECOND);
    assert.deepEqual(
      await used(),
      ["1.0 h of 10.0 h", "4.5 h of 10.0 h"],
      round,
    );
    await edit(SITE, "2026-11-16T11:00:00Z");
  }
});

test("a repeated or late webhook counts nothing twice and brings nothing back", async (t) => {
  const { clock, save, track, change, pass, reconcile, row, sent } =
    await workspace(t, WEDNESDAY);
  await save({});
  const start = "2026-11-16T09:00:00Z";
  const id = await track(ANA, SITE, start, "2026-11-16T11:00:00Z");
  const created = JSON.parse(sent("NEW_TIME_ENTRY").requestBody) as object;
  const again = async (event: string, payload: object) => {
    assert.equal((await clock.sendWebhook(event, payload)).status, 204);
    await pass(SECOND);
    return (await row("Site (project)")).Used;
  };
  assert.equal(await again("NEW_TIME_ENTRY", created), "2.0 h of 10.0 h");
  await change(ANA, "PUT", "/" + id, {
    start,
    end: "2026-11-16T14:00:00Z",
    projectId: SITE,
    billable: false,
  });
  // The first version under another event: Clockify now holds 5 h, so the 2 h in the payload must not count.
  assert.equal(await again("TIME_ENTRY_UPDATED", created), "5.0 h of 10.0 h");
  await change(ANA, "DELETE", "/" + id);
  // Clockify can show a new entry late. So the add-on asks for this delivery again, and believes the next attempt.
  assert.equal(
    (await clock.sendWebhook("NEW_TIME_ENTRY", created)).status,
    500,
  );
  assert.equal((await row("Site (project)")).Used, "0.0 h of 10.0 h");
  await pass(MINUTE);
  assert.equal(await again("NEW_TIME_ENTRY", created), "0.0 h of 10.0 h");
  await clock.act("timeEntries.restore", { timeEntryId: id });
  await pass(SECOND);
  // A refusal of the add-on or a failure of Clockify says nothing about the entry, so the deletion must come again.
  for (const kind of ["expired-token", "server-error"] as const) {
    clock.inject({
      kind,
      operation: "timeEntries.get",
      caller: "addon",
      remaining: 100,
    });
    const refused = await clock.sendWebhook("TIME_ENTRY_DELETED", created);
    assert.equal(refused.status, 500, kind);
    clock.clearFaults();
    assert.equal((await row("Site (project)")).Used, "5.0 h of 10.0 h", kind);
  }
  // The old deletion arrives again after the restore. Clockify has the entry, so it stays, also at the next reconcile.
  assert.equal(await again("TIME_ENTRY_DELETED", created), "5.0 h of 10.0 h");
  await reconcile();
  assert.equal((await row("Site (project)")).Used, "5.0 h of 10.0 h");
});

test("when Clockify fails or limits the rate, the webhook answers 500 and the next delivery counts the entry", async (t) => {
  const { clock, save, track, pass, row, sent } = await workspace(t, WEDNESDAY);
  await save({});
  const codes = () =>
    sent("NEW_TIME_ENTRY").attempts.map(({ statusCode }) => statusCode);
  for (const [kind, day, before, after] of [
    ["server-error", "16", "0.0 h of 10.0 h", "2.0 h of 10.0 h"],
    ["clockify-429", "17", "2.0 h of 10.0 h", "4.0 h of 10.0 h"],
  ] as const) {
    clock.inject({ kind, remaining: 100, caller: "addon" });
    const at = `2026-11-${day}T`;
    await track(BEN, SITE, at + "09:00:00Z", at + "11:00:00Z");
    assert.deepEqual(codes(), [500], kind);
    clock.clearFaults();
    assert.equal((await row("Site (project)")).Used, before);
    await pass(MINUTE);
    assert.deepEqual(codes(), [500, 204], kind);
    assert.equal((await row("Site (project)")).Used, after);
  }
});

test("every hour the reconciliation adds missed entries, corrects changed ones and removes lost ones", async (t) => {
  const start = "2026-11-10T09:00:00Z";
  const changed = entry(1, ANA, SITE, start, "2026-11-10T11:00:00Z");
  const removed = entry(
    2,
    BEN,
    SITE,
    "2026-11-11T09:00:00Z",
    "2026-11-11T10:00:00Z",
  );
  const added = entry(
    3,
    BEN,
    SITE,
    "2026-11-12T09:00:00Z",
    "2026-11-12T13:00:00Z",
  );
  const { save, silently, pass, timer, row } = await workspace(t, WEDNESDAY, [
    changed,
    removed,
  ]);
  await save({});
  assert.deepEqual(await timer(), ["started"]);
  assert.equal((await row("Site (project)")).Used, "3.0 h of 10.0 h");
  silently(changed.id, entry(1, ANA, SITE, start, "2026-11-10T11:30:00Z"));
  silently(removed.id);
  silently(added.id, added);
  await pass(50 * MINUTE);
  assert.deepEqual(await timer(), ["skipped"]);
  assert.equal((await row("Site (project)")).Used, "3.0 h of 10.0 h");
  await pass(10 * MINUTE + SECOND);
  assert.deepEqual(await timer(), ["started"]);
  const { Used, Reconciled } = await row("Site (project)");
  assert.equal(Used, "6.5 h of 10.0 h"); // 2.5 + 4
  assert.match(
    Reconciled ?? "",
    /^2026-11-18 13:00 UTC: 3 corrected in the workspace$/,
  );
});

test("an old delivery that names an earlier client of the project does not move its hours", async (t) => {
  const { clock, save, track, row, sent } = await workspace(t, WEDNESDAY);
  await save({ target: "client", id: ACME });
  const day = "2026-11-16T";
  await track(ANA, SITE, day + "09:00:00Z", day + "11:00:00Z");
  assert.equal((await row("Acme (client)")).Used, "2.0 h of 10.0 h");
  // Clockify sent this before the project got its client, and sends it again now.
  const old = JSON.parse(sent("NEW_TIME_ENTRY").requestBody) as object;
  const again = await clock.sendWebhook("TIME_ENTRY_UPDATED", {
    ...old,
    project: { id: SITE, clientId: "" },
  });
  assert.equal(again.status, 204);
  assert.equal((await row("Acme (client)")).Used, "2.0 h of 10.0 h");
});

test("the next delivery takes a project that lost its client out of the client's total", async (t) => {
  const { clock, save, track, row, sent } = await workspace(t, WEDNESDAY);
  await save({ target: "client", id: ACME });
  const day = "2026-11-16T";
  await track(ANA, SITE, day + "09:00:00Z", day + "11:00:00Z");
  const body = JSON.parse(sent("NEW_TIME_ENTRY").requestBody) as object;
  const site = clock.state.projects.find(({ id }) => id === SITE);
  assert.ok(site);
  Object.assign(site, { clientId: "", clientName: "" });
  const deliver = async () =>
    assert.equal(
      (await clock.sendWebhook("TIME_ENTRY_UPDATED", body)).status,
      204,
    );
  // Clockify refuses the read of the project: the client stays as it is, and the delivery is accepted.
  clock.inject({
    kind: "expired-token",
    operation: "projects.get",
    caller: "addon",
    remaining: 1,
  });
  await deliver();
  assert.equal(clock.clearFaults(), 0, "The delivery did not meet the fault.");
  assert.equal((await row("Acme (client)")).Used, "2.0 h of 10.0 h");
  await deliver();
  assert.equal((await row("Acme (client)")).Used, "0.0 h of 10.0 h");
});

test("a project that leaves the client leaves the client's total at the next reconciliation", async (t) => {
  const { clock, save, pass, timer, row } = await workspace(t, WEDNESDAY, [
    entry(1, ANA, SITE, "2026-11-10T09:00:00Z", "2026-11-10T11:00:00Z"),
    entry(2, BEN, APP, "2026-11-11T09:00:00Z", "2026-11-11T12:00:00Z"),
  ]);
  await save({ target: "client", id: ACME });
  await save({ id: APP });
  assert.equal((await row("Acme (client)")).Used, "5.0 h of 10.0 h");
  const app = clock.state.projects.find(({ id }) => id === APP);
  assert.ok(app);
  Object.assign(app, { clientId: "", clientName: "" });
  await pass(HOUR);
  assert.deepEqual(await timer(), ["started"]);
  assert.equal((await row("Acme (client)")).Used, "2.0 h of 10.0 h");
  assert.equal((await row("App (project)")).Used, "3.0 h of 10.0 h");
});

test("an update that arrives while an earlier one is read moves the hours to the new project of the same client", async (t) => {
  const { transport, read, release } = hold(/\/time-entries\/[0-9a-f]+$/);
  const it = await lab(t, "sqlite", { transport });
  await it.save({ target: "client", id: CLIENT });
  const start = Date.now() - 3 * HOUR;
  const on = (projectId: string) =>
    labEntry("0".repeat(23) + "1", projectId, start, start + 2 * HOUR);
  const first = it.deliver("TIME_ENTRY_UPDATED", on(LAB_SITE));
  await read;
  // The add-on takes this one with 202 and reads the entry again for the first one. No webhook had time on App before.
  it.change(on(LAB_APP), true);
  await it.late("TIME_ENTRY_UPDATED", on(LAB_APP), 202);
  release();
  await first;
  assert.equal(await clientSeconds(it), 2 * 3600);
});

test("a late webhook does not bring a project back to a client that it left", async (t) => {
  const { clock, save, track, row, sent, pass } = await workspace(t, WEDNESDAY);
  await save({ target: "client", id: ACME });
  const used = async () => (await row("Acme (client)")).Used;
  await track(ANA, APP, "2026-11-16T09:00:00Z", "2026-11-16T11:00:00Z");
  const old = JSON.parse(sent("NEW_TIME_ENTRY").requestBody) as object;
  assert.equal(await used(), "2.0 h of 10.0 h");
  const app = clock.state.projects.find(({ id }) => id === APP);
  assert.ok(app);
  Object.assign(app, { clientId: "", clientName: "" });
  await track(BEN, APP, "2026-11-17T09:00:00Z", "2026-11-17T10:00:00Z");
  assert.equal(await used(), "0.0 h of 10.0 h");
  assert.equal((await clock.sendWebhook("NEW_TIME_ENTRY", old)).status, 204);
  await pass(SECOND);
  assert.equal(await used(), "0.0 h of 10.0 h");
});

test("a late webhook of a new entry does not count for the client that its project left without an event", async (t) => {
  const it = await lab(t, "sqlite");
  await it.save({ target: "client", id: CLIENT });
  const start = Date.now() - 5 * HOUR;
  const on = (id: string, hours: number) =>
    labEntry(id.padStart(24, "0"), LAB_SITE, start, start + hours * HOUR);
  await it.deliver("NEW_TIME_ENTRY", on("1", 1));
  assert.equal(await clientSeconds(it), 1 * 3600);
  // Clockify creates the second entry, then Site leaves Acme. The event of the entry still names Acme.
  it.change(on("2", 2), true);
  leaveClient(it, LAB_SITE);
  await it.late("NEW_TIME_ENTRY", on("2", 2));
  assert.equal(await clientSeconds(it), 0);
});

test("an older read of a project does not bring back the client that a newer read no longer has", async (t) => {
  const site = hold(new RegExp(`/projects/${LAB_SITE}$`));
  const it = await lab(t, "sqlite", { transport: site.transport });
  await it.save({ target: "client", id: CLIENT });
  const start = Date.now() - 5 * HOUR;
  const on = (id: string, hours: number) =>
    labEntry(id.padStart(24, "0"), LAB_SITE, start, start + hours * HOUR);
  const first = it.deliver("NEW_TIME_ENTRY", on("1", 1));
  await site.read;
  await delay(2); // The second read starts at a later millisecond.
  leaveClient(it, LAB_SITE);
  await it.deliver("NEW_TIME_ENTRY", on("2", 2));
  assert.equal(await clientSeconds(it), 0);
  site.release();
  await first;
  assert.equal(await clientSeconds(it), 0);
});

test("an older list does not bring back the client that a newer read of the project no longer has", async (t) => {
  const list = hold(/\/projects\?/);
  const start = Date.now() - 5 * HOUR;
  const on = (id: string, hours: number) =>
    labEntry(id.padStart(24, "0"), LAB_SITE, start, start + hours * HOUR);
  const it = await lab(t, "sqlite", {
    entries: [on("1", 1)],
    transport: list.transport,
  });
  // The list of the reconciliation that the save starts still has Site under Acme.
  const saved = it.save({ target: "client", id: CLIENT });
  await list.read;
  leaveClient(it, LAB_SITE);
  await it.deliver("NEW_TIME_ENTRY", on("2", 2));
  list.release();
  await saved;
  assert.equal(await clientSeconds(it), 0);
});

test("a refused read of the project keeps the stored client until a reconciliation more than 15 minutes later", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(WEDNESDAY) });
  let refused = false;
  const it = await lab(t, "sqlite", {
    transport: (clock) => async (input, init) => {
      const request = new Request(input, init);
      return refused && request.url.endsWith("/projects/" + LAB_SITE)
        ? Response.json({ code: 403, message: "Forbidden" }, { status: 403 })
        : clock.fetch(request);
    },
  });
  const pass = async (ms: number) => {
    t.mock.timers.tick(ms);
    await it.clock.advance(ms);
  };
  await it.save({ target: "client", id: CLIENT });
  const start = Date.now() - 5 * HOUR;
  const on = (id: string, hours: number) =>
    labEntry(id.padStart(24, "0"), LAB_SITE, start, start + hours * HOUR);
  await it.deliver("NEW_TIME_ENTRY", on("1", 1));
  leaveClient(it, LAB_SITE);
  refused = true;
  // The webhook answers 204. The entry of 2 h is stored, and Site still counts for Acme.
  await it.deliver("NEW_TIME_ENTRY", on("2", 2));
  assert.equal(await clientSeconds(it), 3 * 3600);
  await pass(14 * MINUTE);
  await it.reconcile();
  assert.equal(await clientSeconds(it), 3 * 3600);
  await pass(2 * MINUTE);
  await it.reconcile();
  assert.equal(await clientSeconds(it), 0);
});

test("when Clockify fails the read of the project, the webhook answers 500, and the client counts the entry with the next delivery", async (t) => {
  const { clock, save, track, pass, row, sent } = await workspace(t, WEDNESDAY);
  await save({ id: INTERNAL });
  await save({ target: "client", id: ACME });
  const used = async () => [
    (await row("Internal (project)")).Used,
    (await row("Acme (client)")).Used,
  ];
  // Internal joins Acme. No event says so.
  const internal = clock.state.projects.find(({ id }) => id === INTERNAL);
  assert.ok(internal);
  Object.assign(internal, { clientId: ACME, clientName: "Acme" });
  clock.inject({
    kind: "server-error",
    remaining: 100,
    caller: "addon",
    operation: "projects.get",
  });
  await track(BEN, INTERNAL, "2026-11-16T09:00:00Z", "2026-11-16T11:00:00Z");
  const codes = () =>
    sent("NEW_TIME_ENTRY").attempts.map(({ statusCode }) => statusCode);
  assert.deepEqual(codes(), [500]);
  // The entry itself is right at once.
  assert.deepEqual(await used(), ["2.0 h of 10.0 h", "0.0 h of 10.0 h"]);
  clock.clearFaults();
  await pass(MINUTE);
  assert.deepEqual(codes(), [500, 204]);
  assert.deepEqual(await used(), ["2.0 h of 10.0 h", "2.0 h of 10.0 h"]);
});

test("a reconciliation keeps an entry that the list does not show, until Clockify does not have it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(WEDNESDAY) });
  const start = Date.now() - 5 * HOUR;
  const tracked = labEntry(
    "0".repeat(23) + "1",
    LAB_SITE,
    start,
    start + 2 * HOUR,
  );
  const it = await lab(t, "sqlite", {
    transport: (clock) => async (input, init) => {
      const request = new Request(input, init);
      const answer = await clock.fetch(request);
      if (!/\/user\/[0-9a-f]+\/time-entries\?/.test(request.url)) return answer;
      const rows = (await answer.json()) as { readonly id: string }[];
      const headers = new Headers(answer.headers);
      headers.delete("content-length");
      return Response.json(
        rows.filter(({ id }) => id !== tracked.id),
        { headers },
      );
    },
  });
  const pass = async (ms: number) => {
    t.mock.timers.tick(ms);
    await it.clock.advance(ms);
  };
  await it.save({ target: "client", id: CLIENT });
  await it.deliver("NEW_TIME_ENTRY", tracked);
  await pass(14 * MINUTE);
  await it.reconcile();
  assert.equal(await clientSeconds(it), 2 * 3600);
  // Clockify loses the entry, and no event says so.
  it.change(tracked, false);
  await pass(2 * MINUTE);
  await it.reconcile();
  assert.equal(await clientSeconds(it), 0);
});

test("a member sees the pace but cannot open the tab or the settings, nor save, remove or reconcile", async (t) => {
  const { clock, call, anonymous, save, track, row } = await workspace(
    t,
    WEDNESDAY,
  );
  await save({});
  await track(BEN, SITE, "2026-11-16T09:00:00Z", "2026-11-16T11:00:00Z");
  const member = { role: "member", user: BEN } as const;
  const sidebar = await clock.sendComponent("/components/overview", member);
  assert.equal(
    table(await sidebar.text()).get("Site (project)")?.Used,
    "2.0 h of 10.0 h",
  );
  for (const path of ["/components/retainers", "/settings"])
    assert.equal((await clock.sendComponent(path, member)).status, 403, path);
  const body = { target: "project", id: SITE };
  for (const path of ["save", "remove", "reconcile"]) {
    const route = "/actions/" + path;
    const refused = await call(route, { ...member, method: "POST", body });
    assert.equal(refused.status, 403, path);
    const stranger = await anonymous(route, { method: "POST" });
    assert.equal(stranger.status, 401, path);
  }
  assert.equal((await row("Site (project)")).Used, "2.0 h of 10.0 h");
});
