import assert from "node:assert/strict";
import { test } from "node:test";
import { batchId } from "../src/lib/destination.js";
import { checkPage } from "./page.js";
import {
  checkReapprovalByAnotherManager,
  entry,
  lab,
  MANAGER,
  MANAGER2,
  OUTSIDER,
  PAYROLL,
  WEEKS,
  WORKER,
  WORKER2,
  type Lab,
} from "./lab.js";

const [WEEK, OTHER_WEEK] = WEEKS;
const HOUR = 3_600_000;

/** Lengthen the first entry of a worker in a week by an hour. */
async function lengthen(world: Lab, options?: { deliver?: boolean }) {
  const target = world
    .entries()
    .find(
      ({ userId, timeInterval }) =>
        userId === WORKER && timeInterval.start.startsWith(WEEK),
    );
  assert.ok(target);
  await world.edit(
    target.id,
    (entry) => ({
      ...entry,
      timeInterval: {
        ...entry.timeInterval,
        end: new Date(Date.parse(entry.timeInterval.end) + HOUR).toISOString(),
      },
    }),
    options,
  );
}

/** Prepare and approve one week. */
async function approve(world: Lab, week: string) {
  await world.act(MANAGER, "/actions/prepare", { period: week });
  await world.idle();
  const digest = (await world.period(week))?.digest;
  const approved = await world.act(MANAGER, "/actions/approve", {
    period: week,
    digest,
  });
  assert.equal(approved.status, 200, approved.body.message);
}

test("with the installing owner in America/New_York, each week pays the time that starts in its UTC week", async () => {
  // Four half hours around Monday 00:00 UTC, where the two weeks meet: an hour on each side.
  await using world = await lab({
    timeZone: "America/New_York",
    entries: [
      entry(WORKER, WEEK, 6, 0.5, true, 22),
      entry(WORKER, WEEK, 6, 0.5, true, 23.5),
      entry(WORKER, OTHER_WEEK, 0, 0.5, true, 0),
      entry(WORKER, OTHER_WEEK, 0, 0.5, true, 1.5),
    ],
  });
  await world.configure();
  for (const week of WEEKS) {
    const answer = await world.act(MANAGER, "/actions/prepare", {
      period: week,
    });
    assert.equal(answer.status, 200, answer.body.message);
    await world.idle();
    const period = await world.period(week);
    assert.equal(period?.stage, "open");
    // The worker's two 8 h days of the week, and the hour on this week's side of the boundary.
    assert.equal(
      period.lines.find(({ userId }) => userId === WORKER)?.seconds,
      17 * 3600,
      week,
    );
  }
  assert.deepEqual(world.errors, []);
});

test("a break and a day off give no hours to pay", async () => {
  await using world = await lab({
    entries: [
      { ...entry(WORKER, WEEK, 1, 0.5), type: "BREAK" },
      { ...entry(WORKER, WEEK, 3, 8), type: "TIME_OFF" },
      { ...entry(WORKER, WEEK, 4, 8), type: "HOLIDAY" },
    ],
  });
  await world.configure();
  await world.act(MANAGER, "/actions/prepare", { period: WEEK });
  await world.idle();
  const lines = (await world.period(WEEK))?.lines ?? [];
  assert.equal(
    lines.find(({ userId }) => userId === WORKER)?.seconds,
    16 * 3600,
  );
});

for (const store of ["sqlite", "postgres"] as const)
  test(`${store}: a week goes from prepared to exported once, with the lines both people saw`, async () => {
    await using world = await lab({ store });
    await world.configure();
    await world.throughConfirm(WEEK);
    await world.idle();
    const period = await world.period(WEEK);
    assert.equal(period?.stage, "exported");
    assert.equal(world.sink.commitsOf(WEEK), 1);
    const [sent] = world.sink.received;
    assert.ok(sent);
    assert.equal(sent.key, batchId(world.identity.workspaceId, WEEK));
    assert.equal(sent.digest, period.approval?.digest);
    assert.equal(sent.digest, period.confirmation?.digest);
    // The payroll system receives exactly these fields; Sunday's 3 h are in the week.
    assert.deepEqual(
      {
        ...sent.body,
        lines: [...(sent.body.lines as { userId: string }[])].sort((a, b) =>
          a.userId.localeCompare(b.userId),
        ),
      },
      {
        batchId: batchId(world.identity.workspaceId, WEEK),
        workspaceId: world.identity.workspaceId,
        period: { start: "2026-11-23", end: "2026-11-29" },
        digest: period.digest,
        approvedBy: MANAGER,
        confirmedBy: PAYROLL,
        lines: [
          { userId: MANAGER, name: "Mina Manager", seconds: 16 * 3600 },
          { userId: WORKER, name: "Wes Worker", seconds: 16 * 3600 },
          { userId: WORKER2, name: "Wren Worker", seconds: 19 * 3600 },
        ],
      },
    );
    assert.deepEqual(
      period.history.map(({ event, by }) => `${event}:${by}`),
      [
        `prepare:${MANAGER}`,
        "prepared:system",
        `approved:${MANAGER}`,
        `confirmed:${PAYROLL}`,
        "sending:system",
        "exported:system",
      ],
    );
    await world.hourly();
    assert.equal(
      world.sink.commitsOf(WEEK),
      1,
      "The hourly check sends nothing more.",
    );
    assert.deepEqual(world.errors, []);
  });

test("only the people named for a duty can do it, and an approver cannot confirm their own approval", async () => {
  await using world = await lab();
  await world.configure({ payroll: [PAYROLL, MANAGER] });
  const prepare = { period: WEEK };
  assert.equal(
    (await world.act(OUTSIDER, "/actions/prepare", prepare)).status,
    403,
  );
  assert.equal(
    (await world.act(PAYROLL, "/actions/prepare", prepare)).status,
    403,
  );
  assert.equal(
    await world.period(WEEK),
    undefined,
    "A refusal changes nothing.",
  );
  assert.equal(
    (await world.act(MANAGER, "/actions/prepare", prepare)).status,
    200,
  );
  await world.idle();
  const { digest } = (await world.period(WEEK))!;
  const decision = { period: WEEK, digest };
  assert.equal(
    (await world.act(PAYROLL, "/actions/approve", decision)).status,
    403,
  );
  assert.equal(
    (await world.act(MANAGER, "/actions/confirm", decision)).status,
    409,
  );
  assert.equal(
    (await world.act(MANAGER, "/actions/approve", decision)).status,
    200,
  );
  const own = await world.act(MANAGER, "/actions/confirm", decision);
  assert.equal(own.status, 403);
  assert.match(own.body.message ?? "", /approved a period cannot also confirm/);
  assert.equal(
    (await world.act(MANAGER2, "/actions/confirm", decision)).status,
    403,
  );
  assert.equal((await world.period(WEEK))?.stage, "approved");
  assert.equal(
    (await world.act(PAYROLL, "/actions/confirm", decision)).status,
    200,
  );
  await world.idle();
  assert.equal((await world.period(WEEK))?.stage, "exported");
});

test("a week that has not ended, or is not a Monday, cannot be prepared", async () => {
  await using world = await lab();
  await world.configure();
  for (const period of ["2026-11-24", "2999-01-04", "x", 7])
    assert.equal(
      (await world.act(MANAGER, "/actions/prepare", { period })).status,
      400,
    );
});

test("a change after approval reopens the week, and the export carries only the re-approved lines", async () => {
  await using world = await lab();
  await world.configure();
  assert.equal(
    (await world.act(MANAGER, "/actions/prepare", { period: WEEK })).status,
    200,
  );
  await world.idle();
  const before = (await world.period(WEEK))!;
  await world.act(MANAGER, "/actions/approve", {
    period: WEEK,
    digest: before.digest,
  });
  await lengthen(world);
  const changed = (await world.period(WEEK))!;
  assert.equal(changed.stage, "changed");
  assert.equal(changed.history.at(-1)?.event, "changed");
  const stale = await world.act(PAYROLL, "/actions/confirm", {
    period: WEEK,
    digest: before.digest,
  });
  assert.equal(stale.status, 409);
  assert.equal(world.sink.received.length, 0);

  await world.throughConfirm(WEEK);
  await world.idle();
  const exported = (await world.period(WEEK))!;
  assert.equal(exported.stage, "exported");
  assert.notEqual(exported.digest, before.digest);
  assert.equal(
    exported.lines.find(({ userId }) => userId === WORKER)?.seconds,
    17 * 3600,
  );
  assert.equal(world.sink.commitsOf(WEEK), 1);
  assert.equal(world.sink.received[0]?.digest, exported.digest);
});

test("a week re-approved by another manager after a change names that manager in the batch", async () => {
  await using world = await lab();
  await world.configure();
  await checkReapprovalByAnotherManager(world, WEEK);
});

test("an approval of lines that changed before it is refused", async () => {
  await using world = await lab();
  await world.configure();
  await world.act(MANAGER, "/actions/prepare", { period: WEEK });
  await world.idle();
  const { digest } = (await world.period(WEEK))!;
  await lengthen(world);
  const late = await world.act(MANAGER, "/actions/approve", {
    period: WEEK,
    digest,
  });
  assert.equal(late.status, 409);
  assert.equal((await world.period(WEEK))?.stage, "changed");
});

test("a lost delivery is caught by the hourly check, and a change after export is flagged without a second export", async () => {
  await using world = await lab();
  await world.configure();
  await world.act(MANAGER, "/actions/prepare", { period: WEEK });
  await world.idle();
  const { digest } = (await world.period(WEEK))!;
  await world.act(MANAGER, "/actions/approve", { period: WEEK, digest });
  await lengthen(world, { deliver: false });
  assert.equal(
    (await world.period(WEEK))?.stage,
    "approved",
    "No delivery arrived.",
  );
  await world.hourly();
  assert.equal((await world.period(WEEK))?.stage, "changed");

  await world.throughConfirm(WEEK);
  await world.idle();
  await lengthen(world);
  const flagged = (await world.period(WEEK))!;
  assert.equal(flagged.stage, "exported");
  assert.ok(flagged.changedAfterExport);
  await world.hourly();
  assert.equal(world.sink.commitsOf(WEEK), 1);
  assert.equal(
    (await world.period(WEEK))?.history.filter(
      ({ event }) => event === "changed-after-export",
    ).length,
    1,
    "A repeated check flags the same change once.",
  );
});

test("an answer lost after the payroll system kept the batch is read back, not sent again", async () => {
  for (const fault of ["fail-after", "drop-after"] as const) {
    await using world = await lab();
    await world.configure();
    world.sink.faults.push(fault);
    await world.throughConfirm(WEEK);
    await world.idle();
    assert.equal((await world.period(WEEK))?.stage, "exported", fault);
    assert.equal(world.sink.commitsOf(WEEK), 1, fault);
    assert.equal(world.sink.received.length, 1, fault);
  }
});

test("a refused export waits for payroll to try again, and then goes once", async () => {
  for (const fault of ["fail-before", "refuse"] as const) {
    await using world = await lab();
    await world.configure();
    world.sink.faults.push(fault);
    await world.throughConfirm(WEEK);
    await world.idle();
    const refused = (await world.period(WEEK))!;
    assert.equal(refused.stage, "confirmed", fault);
    assert.equal(refused.export?.status, "refused", fault);
    await world.hourly();
    assert.equal(
      world.sink.received.length,
      1,
      "The hourly check does not retry a refusal.",
    );
    assert.equal(
      (await world.act(MANAGER, "/actions/retry", { period: WEEK })).status,
      403,
    );
    assert.equal(
      (await world.act(PAYROLL, "/actions/retry", { period: WEEK })).status,
      200,
    );
    await world.idle();
    assert.equal((await world.period(WEEK))?.stage, "exported", fault);
    assert.equal(world.sink.commitsOf(WEEK), 1, fault);
    assert.equal(
      new Set(world.sink.received.map(({ key }) => key)).size,
      1,
      "Every attempt carries the same batch ID.",
    );
  }
});

test("a payroll system that asks to wait gets the week later, with the time as it is then", async () => {
  for (const changed of [false, true]) {
    await using world = await lab();
    await world.configure();
    world.sink.faults.push("wait");
    await world.throughConfirm(WEEK);
    await world.idle();
    assert.equal((await world.period(WEEK))?.export?.status, "queued");
    if (changed) {
      const target = world
        .entries()
        .find(({ timeInterval }) => timeInterval.start.startsWith(WEEK));
      assert.ok(target);
      await world.edit(target.id, (entry) => ({
        ...entry,
        timeInterval: {
          ...entry.timeInterval,
          end: new Date(
            Date.parse(entry.timeInterval.end) + HOUR,
          ).toISOString(),
        },
      }));
    }
    await world.hourly();
    // Nobody has the batch yet, so a change reopens the week, and the old lines are never sent.
    assert.equal(
      (await world.period(WEEK))?.stage,
      changed ? "changed" : "exported",
    );
    assert.equal(world.sink.commitsOf(WEEK), changed ? 0 : 1);
    assert.equal(world.sink.received.length, changed ? 1 : 2);
  }
});

test("time that changes during a send that brings nothing reopens the week, and the new hours are exported once", async () => {
  for (const fault of ["fail-before", "refuse", "wait"] as const) {
    await using world = await lab();
    await world.configure();
    world.sink.faults.push(fault);
    world.sink.during(() => lengthen(world));
    await world.throughConfirm(WEEK);
    await world.idle();
    assert.equal((await world.period(WEEK))?.stage, "confirmed", fault);
    // The payroll officer tries a refused export again at once, or the hourly check sends the one that waits.
    if (fault === "refuse")
      await world.act(PAYROLL, "/actions/retry", { period: WEEK });
    else await world.hourly();
    await world.idle();
    assert.equal((await world.period(WEEK))?.stage, "changed", fault);
    assert.equal(world.sink.commitsOf(WEEK), 0, fault);
    await world.throughConfirm(WEEK);
    await world.idle();
    await world.hourly();
    const exported = (await world.period(WEEK))!;
    assert.equal(exported.stage, "exported", fault);
    assert.equal(exported.changedAfterExport, undefined, fault);
    assert.equal(world.sink.commitsOf(WEEK), 1, fault);
    assert.equal(
      world.sink.received.at(-1)?.lines.find(({ userId }) => userId === WORKER)
        ?.seconds,
      17 * 3600,
      fault,
    );
  }
});

test("the lines tell two people with the same name apart, and the export keeps the plain name", async () => {
  await using world = await lab();
  const users = world.clock.state.users as unknown as {
    id: string;
    name: string;
  }[];
  for (const user of users)
    if (user.id === WORKER || user.id === WORKER2) user.name = "Ana Horvat";
  await world.configure();
  await world.act(MANAGER, "/actions/prepare", { period: WEEK });
  await world.idle();
  const html = await (
    await world.clock.sendComponent("/components/payroll", { user: MANAGER })
  ).text();
  assert.match(html, /Ana Horvat \(wes@example\.com\)<\/th><td>16\.00</);
  assert.match(html, /Ana Horvat \(wren@example\.com\)<\/th><td>19\.00</);
  await world.throughConfirm(OTHER_WEEK);
  await world.idle();
  assert.deepEqual(
    world.sink.received[0]?.lines.map(({ name }) => name).toSorted(),
    ["Ana Horvat", "Ana Horvat", "Mina Manager"],
  );
});

/** Confirm a week, and stop the process while the payroll system keeps the batch and gives no answer. */
async function stopWhileSending(world: Lab) {
  await world.configure();
  world.sink.faults.push("hang-after");
  const held = world.sink.hang();
  await world.throughConfirm(WEEK);
  await held;
  assert.equal((await world.period(WEEK))?.export?.status, "sending");
  await world.restart(2 * HOUR);
}

/** Run the hourly jobs until the week is exported, for at most three hours. The old process has a lease of two seconds. */
async function exportedOnce(world: Lab) {
  for (
    let hour = 0;
    hour < 3 && (await world.period(WEEK))?.stage !== "exported";
    hour++
  ) {
    await world.hourly();
    await new Promise((resolve) => setTimeout(resolve, 1_200));
  }
  assert.equal((await world.period(WEEK))?.stage, "exported");
  assert.equal(world.sink.commitsOf(WEEK), 1);
  assert.equal(world.sink.received.length, 1);
}

test("a process that stops while the payroll system holds the answer resumes and does not send twice", async () => {
  await using world = await lab({ leaseMs: 2_000 });
  await stopWhileSending(world);
  await exportedOnce(world);
});

test("an export that was sent gets its answer while Clockify does not give the time of one person", async () => {
  await using world = await lab({ leaseMs: 2_000 });
  const { fetch } = world.clock;
  // Only the process that starts after the stop gets this fetch.
  Object.assign(world.clock, {
    fetch: (...[input, init]: Parameters<typeof fetch>) =>
      (input instanceof Request ? input.url : String(input)).includes(
        `/user/${WORKER2}/time-entries`,
      )
        ? Promise.resolve(new Response(null, { status: 403 }))
        : fetch(input, init),
  });
  await stopWhileSending(world);
  await exportedOnce(world);
});

test("the hourly check asks once for the time of a person in weeks that follow one another", async () => {
  await using world = await lab();
  await world.configure();
  await world.throughConfirm(WEEK);
  await world.throughConfirm(OTHER_WEEK);
  await world.idle();
  const before = world.clock.requests.length;
  await world.hourly();
  const reads = world.clock.requests
    .slice(before)
    .filter(({ path }) => path.endsWith("/time-entries"))
    .map(({ path }) => path);
  assert.ok(reads.some((path) => path.includes(WORKER)));
  assert.deepEqual(reads, [...new Set(reads)]);
});

for (const exported of [true, false])
  test(`an entry that is deleted between two pages of the hourly check changes only its own week, ${exported ? "after an export" : "before an export"}`, async () => {
    const [newer, older] = [WEEK, OTHER_WEEK].sort().reverse() as [
      string,
      string,
    ];
    // Clockify gives 200 entries on a page, the newest first: the edge lies in the older week.
    await using world = await lab({
      entries: [newer, older].flatMap((week) =>
        Array.from({ length: 120 }, (_, index) =>
          entry(WORKER, week, index % 5, 0.05, true, 12 + index / 24),
        ),
      ),
    });
    await world.configure();
    for (const week of [newer, older]) {
      if (exported) await world.throughConfirm(week);
      else await approve(world, week);
    }
    await world.idle();
    const { fetch } = world.clock;
    let deleted = false;
    Object.assign(world.clock, {
      fetch: async (...sent: Parameters<typeof fetch>) => {
        const response = await fetch(...sent);
        const { url } = new Request(...sent);
        if (deleted || !url.includes(`/user/${WORKER}/time-entries`))
          return response;
        deleted = true;
        const all = world.entries();
        all.splice(
          all.findIndex(
            ({ userId, timeInterval }) =>
              userId === WORKER && timeInterval.start >= newer,
          ),
          1,
        );
        return response;
      },
    });
    await world.restart(0);
    const states = async () =>
      Object.fromEntries(
        (await world.periods()).map((period) => [
          period.start,
          period.changedAfterExport ? "flagged" : period.stage,
        ]),
      );
    await world.hourly();
    assert.ok(deleted);
    assert.equal((await states())[older], exported ? "exported" : "approved");
    await world.hourly();
    assert.deepEqual(await states(), {
      [older]: exported ? "exported" : "approved",
      [newer]: exported ? "flagged" : "changed",
    });
  });

/**
 * A worker with more rows in one week than one page holds, and a break as the newest row. Each time `during` says so, the
 * break is deleted between two pages, so the first row of the second page moves to the first one. A new break comes after
 * the second page, so that the next read has the same edge.
 */
async function longWeek(during: () => boolean) {
  const pause = () => ({
    ...entry(WORKER, WEEK, 6, 0.05, false, 20),
    type: "BREAK" as const,
  });
  const world = await lab({
    entries: [
      ...Array.from({ length: 240 }, (_, index) =>
        entry(WORKER, WEEK, index % 5, 0.05, true, 12 + index / 48),
      ),
      pause(),
    ],
  });
  await world.configure();
  const { fetch } = world.clock;
  let gone = false;
  Object.assign(world.clock, {
    fetch: async (...sent: Parameters<typeof fetch>) => {
      const response = await fetch(...sent);
      const { url } = new Request(...sent);
      if (!url.includes(`/user/${WORKER}/time-entries`)) return response;
      const all = world.entries();
      const page = new URL(url).searchParams.get("page");
      if (page === "1" && during()) {
        all.splice(
          all.findIndex(({ type }) => type === "BREAK"),
          1,
        );
        gone = true;
      } else if (page === "2" && gone) {
        all.push(pause());
        gone = false;
      }
      return response;
    },
  });
  await world.restart(0);
  return world;
}

test("a week with more entries than a page is paid in full when an entry goes during the preparation and during the export", async () => {
  let deletions = 0;
  await using world = await longWeek(() => deletions-- > 0);
  deletions = 1;
  await world.act(MANAGER, "/actions/prepare", { period: WEEK });
  await world.idle();
  assert.ok(deletions < 1);
  const digest = (await world.period(WEEK))?.digest;
  await world.act(MANAGER, "/actions/approve", { period: WEEK, digest });
  deletions = 1;
  await world.act(PAYROLL, "/actions/confirm", { period: WEEK, digest });
  await world.idle();
  assert.ok(deletions < 1);
  const paid = world.sink.received
    .at(-1)
    ?.lines.find(({ userId }) => userId === WORKER)?.seconds;
  // 240 entries of 3 minutes and the two days of 8 hours that each worker has.
  assert.equal(paid, 240 * 180 + 16 * 3600);
});

test("a week whose entries change during every read is not given to anybody for approval", async () => {
  let changing = true;
  let reads = 0;
  await using world = await longWeek(() => {
    reads++;
    return changing;
  });
  await world.act(MANAGER, "/actions/prepare", { period: WEEK });
  await world.idle();
  assert.equal((await world.period(WEEK))?.stage, "preparing");
  assert.match(world.errors.join("\n"), /changed during each/);
  // It gives up after five reads, as the error says, and leaves the week to the hourly check.
  assert.equal(reads, 5);
  changing = false;
  await world.hourly();
  assert.equal((await world.period(WEEK))?.stage, "open");
});

test("two weeks are independent, and removal leaves no data", async () => {
  await using world = await lab();
  await world.configure();
  await world.throughConfirm(WEEK);
  await world.throughConfirm(OTHER_WEEK);
  await world.idle();
  assert.equal(world.sink.commitsOf(WEEK), 1);
  assert.equal(world.sink.commitsOf(OTHER_WEEK), 1);
  const page = await world.clock.sendComponent("/components/payroll", {
    user: OUTSIDER,
    role: "member",
  });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Exported\./);
  assert.ok((await world.clock.sendLifecycle("DELETED")).ok);
  assert.deepEqual(await world.app.residualData(world.identity), {});
});

test("the page and the action answers show what was stored, checked against Clockify's time and the history", async () => {
  await using world = await lab();
  await checkPage(world);
});
