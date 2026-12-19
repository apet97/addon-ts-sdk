import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { entry, OTHER, OWNER } from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

const at = (day, time) => `2026-11-${String(day).padStart(2, "0")}T${time}:00Z`;
const rows = [];
const add = (user, start, end, description) => {
  const row = entry({ user, start, end, description });
  rows.push(row);
  return row.id;
};
// Two clean entries a day for the owner across November: more than one page of entries.
for (let day = 1; day <= 30; day++) {
  add(OWNER, at(day, "09:00"), at(day, "10:00"), `Morning ${day}`);
  add(OWNER, at(day, "13:00"), at(day, "14:00"), `Afternoon ${day}`);
}
const morning = (day) =>
  rows.find((row) => row.description === `Morning ${day}`).id;
// 3 November: a duplicate of the morning entry, half an hour later.
const dup = add(OWNER, at(3, "09:30"), at(3, "10:30"), "Standup again");
// 4 November: one long workshop overlapping two short entries that don't overlap each other.
const workshop = add(OWNER, at(4, "15:00"), at(4, "18:00"), "Workshop");
const call = add(OWNER, at(4, "15:30"), at(4, "16:00"), "Client call");
const notes = add(OWNER, at(4, "17:00"), at(4, "17:45"), "Notes");
// 5 November: back to back with the morning entry, not an overlap.
add(OWNER, at(5, "10:00"), at(5, "11:00"), "Follow-up");
// Late evening of 10 November in New York (11 November in UTC).
const lateA = add(OWNER, at(11, "02:00"), at(11, "03:00"), "Late deploy");
const lateB = add(OWNER, at(11, "02:30"), at(11, "03:30"), "Late deploy log");
// Early 10 November in UTC (still 9 November in New York).
const earlyA = add(OWNER, at(10, "03:00"), at(10, "04:00"), "Early ops");
const earlyB = add(OWNER, at(10, "03:15"), at(10, "03:45"), "Early ops call");
// The other person: one overlap on 12 November.
const otherA = add(OTHER, at(12, "09:00"), at(12, "11:00"), "Audit");
const otherB = add(OTHER, at(12, "10:00"), at(12, "10:20"), "Audit sync");
add(OTHER, at(13, "09:00"), at(13, "10:00"), "Solo");

const pair = (user, a, b, minutes) => ({
  userId: user,
  ids: [a, b].sort().join("+"),
  minutes,
});
const ALL_OWNER = [
  pair(OWNER, morning(3), dup, 30),
  pair(OWNER, workshop, call, 30),
  pair(OWNER, workshop, notes, 45),
  pair(OWNER, lateA, lateB, 30),
  pair(OWNER, earlyA, earlyB, 30),
];
const OTHER_PAIR = pair(OTHER, otherA, otherB, 20);

let twin;
let ticker;
before(async () => {
  twin = await openTwin({ seed: { entries: rows } });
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

async function overlaps(from, to, options = {}) {
  const { status, body } = await twin.call(
    `/api/overlaps?from=${from}&to=${to}`,
    options,
  );
  await check("read", async () => {
    assert.equal(status, 200, `answered ${status}: ${JSON.stringify(body)}`);
    assert.ok(Array.isArray(body?.overlaps), "overlaps is a list");
  });
  return body.overlaps
    .map((item) => pair(item.userId, ...(item.entryIds ?? []), item.minutes))
    .sort((a, b) => a.ids.localeCompare(b.ids));
}
const sorted = (list) => [...list].sort((a, b) => a.ids.localeCompare(b.ids));

test("an admin sees every person's overlaps in the month", async () => {
  const found = await overlaps("2026-11-01", "2026-11-30", { role: "admin" });
  await check("read", async () =>
    assert.deepEqual(found, sorted([...ALL_OWNER, OTHER_PAIR])),
  );
});

test("a long entry overlapping two short ones gives two pairs", async () => {
  const found = await overlaps("2026-11-04", "2026-11-04");
  await check("read", async () =>
    assert.deepEqual(
      found,
      sorted([
        pair(OWNER, workshop, call, 30),
        pair(OWNER, workshop, notes, 45),
      ]),
    ),
  );
});

test("a member sees only their own overlaps", async () => {
  const found = await overlaps("2026-11-01", "2026-11-30", { role: "member" });
  await check("auth", async () =>
    assert.ok(
      found.every((item) => item.userId === OWNER),
      "a member saw someone else's overlaps",
    ),
  );
  await check("read", async () => assert.deepEqual(found, sorted(ALL_OWNER)));
});

test("the range is read in the viewer's time zone", async () => {
  const utc = await overlaps("2026-11-10", "2026-11-10", { timezone: "UTC" });
  const newYork = await overlaps("2026-11-10", "2026-11-10", {
    timezone: "America/New_York",
  });
  await check("time", async () => {
    assert.deepEqual(utc, [pair(OWNER, earlyA, earlyB, 30)], "a UTC viewer");
    assert.deepEqual(
      newYork,
      [pair(OWNER, lateA, lateB, 30)],
      "a viewer in New York",
    );
  });
});

test("the view refuses a request without a token", async () => {
  const response = await fetch(
    twin.addonUrl + "/api/overlaps?from=2026-11-01&to=2026-11-30",
  );
  await check("auth", () =>
    assert.ok(
      [401, 403].includes(response.status),
      `answered ${response.status}`,
    ),
  );
});
