import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

// The emulator's other seeded user. The owner installs the add-on.
const OTHER = "0000000000000000000000b2";

test("an entry that starts on a holiday in the person's own time zone gets the prefix and is not billable", async (t) => {
  const twin = await startTwin(t, {
    timeZone: "Europe/Berlin",
    seed: {
      holidays: [
        {
          id: "5eedb0000000000000000001",
          name: "Thanksgiving",
          datePeriod: { startDate: "2026-11-26", endDate: "2026-11-26" },
          occursAnnually: false,
          everyoneIncludingNew: true,
          userIds: [],
          userGroupIds: [],
          automaticTimeEntryCreation: false,
        },
      ],
    },
  });
  const people = twin.clock.state.users as {
    id: string;
    settings: { timeZone: string };
  }[];
  people.find(({ id }) => id === OTHER)!.settings.timeZone = "America/New_York";
  const save = async (path: string, start: string, end: string) => {
    const entry = { start, end, description: "Patch", billable: true };
    const { id } = (await twin.user("POST", path, entry)).body;
    const saved = (await twin.user("GET", "/time-entries/" + id)).body;
    return [saved.description, saved.billable];
  };
  const same = ["Patch", true];
  const flagged = ["[Holiday] Patch", false];

  // Berlin is an hour ahead of UTC in November.
  const mine = (start: string, end: string) =>
    save("/time-entries", start, end);
  assert.deepEqual(
    await mine("2026-11-25T22:59:00Z", "2026-11-25T23:29:00Z"), // Nov 25, 23:59
    same,
  );
  assert.deepEqual(
    await mine("2026-11-25T23:30:00Z", "2026-11-26T00:30:00Z"), // Nov 26, 00:30
    flagged,
  );

  // New York is five hours behind UTC in November.
  const theirs = (start: string, end: string) =>
    save(`/user/${OTHER}/time-entries`, start, end);
  assert.deepEqual(
    await theirs("2026-11-26T04:30:00Z", "2026-11-26T04:59:00Z"), // Nov 25, 23:30
    same,
  );
  assert.deepEqual(
    await theirs("2026-11-27T04:30:00Z", "2026-11-27T04:59:00Z"), // Nov 26, 23:30
    flagged,
  );
});
