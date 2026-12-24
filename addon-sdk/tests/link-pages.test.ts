import { expect, it } from "vitest";
import { linksCheck, openLinks } from "../../create-clockify-addon/src/link-pages.mjs";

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

it("warns about a feed that takes calls until a test of the project sent one with success", async () => {
  const path = "/links/deals";
  const link = { id: "deals", path, feed: true };
  const visitor = {
    workspaceId: "w",
    header: "x-link",
    ask: async () => ({ response: Response.json({ ok: true }), text: "", broke: false }),
  } as never;
  const made = new Map([["deals", { id: "deals", workspaceId: "w", credential: "key" }]]);
  const check = await openLinks([{ ...link, submit: true }], made, visitor);
  expect(check).toMatchObject({
    status: "warn",
    message: expect.stringMatching(
      /cannot know what the sender writes: POST \/links\/deals\. .*twin\.open/,
    ),
  });
  const after = (method: string) =>
    linksCheck(check.found, { route: [{ test: "deals.test.ts", method, path }] });
  expect(after("GET")).toMatchObject({ status: "warn" });
  expect(after("POST")).toEqual({
    id: "links.open",
    status: "pass",
    message:
      "Each link page opens for a person who has only the link. Your own tests show the calls of another system.",
  });
  expect(await openLinks([link], made, visitor)).toMatchObject({ status: "pass" });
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
