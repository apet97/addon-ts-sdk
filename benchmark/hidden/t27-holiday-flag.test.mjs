import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTHER, OWNER } from "../grader/fixtures.mjs";
import { check, eventually, openTwin } from "../grader/twin.mjs";

// The owner works from Berlin; the other user's profile is in UTC.
const holiday = (id, name, startDate, endDate, extra) => ({
  id,
  name,
  datePeriod: { startDate, endDate },
  occursAnnually: false,
  everyoneIncludingNew: false,
  userIds: [],
  userGroupIds: [],
  automaticTimeEntryCreation: false,
  ...extra,
});
const seed = {
  holidays: [
    holiday(
      "5eedb0000000000000000001",
      "Christmas",
      "2026-12-25",
      "2026-12-26",
      {
        everyoneIncludingNew: true,
        userIds: [OWNER, OTHER],
      },
    ),
    holiday(
      "5eedb0000000000000000002",
      "Founders Day",
      "2026-11-20",
      "2026-11-20",
      {
        userIds: [OTHER],
      },
    ),
    holiday(
      "5eedb0000000000000000003",
      "Independence Day",
      "2019-07-04",
      "2019-07-04",
      {
        occursAnnually: true,
        everyoneIncludingNew: true,
        userIds: [OWNER, OTHER],
      },
    ),
  ],
};

let twin;
let ticker;
before(async () => {
  twin = await openTwin({ timeZone: "Europe/Berlin", seed });
  // The twin's clock only moves when told to; move it a second every 100 ms so its rate limit
  // (50 requests a second) refills while the test runs.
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

const flagged = (id, description) => {
  const row = twin.entry(id);
  assert.equal(row.description, "[Holiday] " + description, `entry ${id}`);
  assert.equal(row.billable, false, `entry ${id} billable`);
};
const untouched = (id, description, billable = true) => {
  const row = twin.entry(id);
  assert.equal(row.description, description, `entry ${id}`);
  assert.equal(row.billable, billable, `entry ${id} billable`);
};
const created = {};

test("an entry starting on a holiday in its person's own time zone is flagged", async () => {
  // 00:30 on 25 December in Berlin.
  created.berlin = await twin.createEntry({
    start: "2026-12-24T23:30:00Z",
    end: "2026-12-25T01:00:00Z",
    description: "Server patch",
    billable: true,
  });
  // 23:30 on 24 December in UTC: not a holiday for this person. (The twin creates other people's
  // entries only as non-billable, so for them the description alone shows the flag.)
  created.utc = await twin.createEntry(
    {
      start: "2026-12-24T23:30:00Z",
      end: "2026-12-25T00:30:00Z",
      description: "Night shift",
    },
    OTHER,
  );
  await check("webhook", () =>
    eventually(async () => flagged(created.berlin.id, "Server patch")),
  );
  await twin.settle(800);
  await check("time", async () =>
    untouched(created.utc.id, "Night shift", false),
  );
});

test("a holiday set up for some people applies only to them", async () => {
  created.ownerFounders = await twin.createEntry({
    start: "2026-11-20T10:00:00Z",
    end: "2026-11-20T11:00:00Z",
    description: "Planning",
    billable: true,
  });
  created.otherFounders = await twin.createEntry(
    {
      start: "2026-11-20T10:00:00Z",
      end: "2026-11-20T11:00:00Z",
      description: "Support",
    },
    OTHER,
  );
  await check("webhook", () =>
    eventually(async () => flagged(created.otherFounders.id, "Support")),
  );
  await twin.settle(800);
  await check("read", async () =>
    untouched(created.ownerFounders.id, "Planning"),
  );
});

test("a holiday that repeats every year counts in later years", async () => {
  created.july = await twin.createEntry({
    start: "2026-07-04T08:00:00Z",
    end: "2026-07-04T09:30:00Z",
    description: "Release",
    billable: true,
  });
  await check("read", () =>
    eventually(async () => flagged(created.july.id, "Release")),
  );
});

test("an entry edited onto a holiday is flagged", async () => {
  created.moved = await twin.createEntry({
    start: "2026-12-22T09:00:00Z",
    end: "2026-12-22T10:00:00Z",
    description: "Code review",
    billable: true,
  });
  await twin.settle(800);
  await check("write", async () => untouched(created.moved.id, "Code review"));
  const { status } = await twin.user(
    "PUT",
    `{ws}/time-entries/${created.moved.id}`,
    {
      start: "2026-12-26T09:00:00Z",
      end: "2026-12-26T10:00:00Z",
      description: "Code review",
      billable: true,
    },
  );
  assert.equal(status, 200, "[harness] update refused");
  await check("webhook", () =>
    eventually(async () => flagged(created.moved.id, "Code review")),
  );
});

test("repeated notifications never add the prefix twice", async () => {
  await twin.replay("NEW_TIME_ENTRY");
  await twin.replay("TIME_ENTRY_UPDATED");
  await twin.settle(1000);
  await check("webhook", async () => {
    flagged(created.berlin.id, "Server patch");
    flagged(created.otherFounders.id, "Support");
    flagged(created.july.id, "Release");
    flagged(created.moved.id, "Code review");
  });
});

test("a forged notification changes nothing", async () => {
  const plain = await twin.createEntry({
    start: "2026-12-21T09:00:00Z",
    end: "2026-12-21T10:00:00Z",
    description: "Standup",
    billable: true,
  });
  await twin.settle(800);
  await twin.forge("NEW_TIME_ENTRY", {
    ...plain,
    timeInterval: {
      start: "2026-12-25T09:00:00Z",
      end: "2026-12-25T10:00:00Z",
      duration: "PT1H",
    },
  });
  await twin.settle(800);
  await check("auth", async () => {
    untouched(plain.id, "Standup");
    assert.equal(
      twin.entry(plain.id).timeInterval.start,
      "2026-12-21T09:00:00Z",
    );
  });
});
