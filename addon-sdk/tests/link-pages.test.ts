import { expect, it } from "vitest";
import { openLinks } from "../../create-clockify-addon/src/link-pages.mjs";

/** The verdict about a feed that answers with these events. */
const feedOf = async (...events: string[][]) => {
  const body = [
    "BEGIN:VCALENDAR",
    ...events.flatMap((lines) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"]),
    "END:VCALENDAR",
    "",
  ].join("\r\n");
  const response = new Response(body, { headers: { "content-type": "text/calendar" } });
  return (await openLinks(
    [{ id: "away", path: "/feeds/away", feed: true }],
    new Map([["away", { id: "away", workspaceId: "w", credential: "key" }]]),
    {
      workspaceId: "w",
      header: "x-link",
      origin: "https://addon.example",
      world: {},
      ask: () => Promise.resolve({ response, text: "", broke: false }),
    } as never,
  )) as { status: string; message: string };
};

it("fails a calendar whose events replace each other or end before they start", async () => {
  // An add-on that knows an absence by its person and day gives two absences of one day the same UID.
  const twice = await feedOf(
    ["UID:ana-2026", " 1221", "DTSTART;VALUE=DATE:20261221", "DTEND;VALUE=DATE:20261222"],
    ["UID:ana-20261221", "DTSTART;VALUE=DATE:20261221", "DTEND;VALUE=DATE:20261222"],
  );
  expect(twice.status).toBe("fail");
  expect(twice.message).toContain("ana-20261221");
  const backwards = await feedOf(["UID:a", "DTSTART:20261221T140000Z", "DTEND:20261221T090000Z"]);
  expect(backwards.status).toBe("fail");
  expect(backwards.message).toContain("ends before it starts");
});

it("passes a calendar with a changed date of a series and with times in two zones", async () => {
  const right = await feedOf(
    ["UID:a", "DTSTART:20261221T090000Z", "DTEND:20261221T110000Z", "RRULE:FREQ=DAILY;COUNT=3"],
    [
      "UID:a",
      "RECURRENCE-ID:20261222T090000Z",
      "DTSTART:20261222T100000Z",
      "DTEND:20261222T120000Z",
    ],
    // A flight to the west lands before it started, on the clocks of the two places.
    [
      "UID:b",
      "DTSTART;TZID=Europe/Belgrade:20261221T120000",
      "DTEND;TZID=America/New_York:20261221T100000",
    ],
    // An alarm has no UID and no start of its own.
    ["UID:c", "DTSTART;VALUE=DATE:20261221", "BEGIN:VALARM", "TRIGGER:-PT5M", "END:VALARM"],
  );
  expect(right).toMatchObject({ status: "pass" });
});
