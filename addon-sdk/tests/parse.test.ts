import { describe, expect, it } from "vitest";
import { csv, parseCsv, parseTime } from "../src/define";

const read = (text: string, timeZone = "UTC") => {
  const parsed = parseTime(text, timeZone);
  return parsed && { ...parsed, time: new Date(parsed.time).toISOString() };
};
const at = (time: string, skipped = false) => ({ time, skipped });

describe("parseTime", () => {
  it.each([
    ["2026-12-05 09:00", "2026-12-05T09:00:00.000Z"],
    [" 2026-12-05T09:00:30 ", "2026-12-05T09:00:30.000Z"],
    ["2026-12-05T09:00:00z", "2026-12-05T09:00:00.000Z"],
    ["2026-12-05 09:00+05:45", "2026-12-05T03:15:00.000Z"],
    ["2026-12-05T09:00:00-0330", "2026-12-05T12:30:00.000Z"],
    ["2028-02-29 00:00", "2028-02-29T00:00:00.000Z"],
  ])("reads %j", (text, time) => {
    expect(read(text)).toEqual(at(time));
  });

  it.each([
    "",
    "2026-12-05",
    "09:00",
    "5.12.2026 09:00",
    "2026-12-05 9:00",
    "2026-12-05 09:00 UTC",
    "2026-02-30 09:00",
    "2026-02-30T09:00:00Z",
    "2027-02-29 09:00",
    "2026-13-01 09:00",
    "2026-00-10 09:00",
    "2026-12-00 09:00",
    "2026-12-05 09:75",
    "2026-12-05 24:00",
    "2026-12-05 09:00:60",
    "2026-12-05T09:00:00+99:99",
    "2026-12-05T09:00:00+01:60",
  ])("refuses %j", (text) => {
    for (const timeZone of ["UTC", "Europe/Belgrade"])
      expect(parseTime(text, timeZone)).toBeUndefined();
  });

  it("throws for an unknown zone, also when the text has an offset", () => {
    expect(() => parseTime("2026-12-05T09:00:00Z", "Mars/Base")).toThrow(RangeError);
  });

  it("says that a clock change skips a time, and gives it the offset before the change", () => {
    expect(read("2026-03-08 02:30", "America/New_York")).toEqual(
      at("2026-03-08T07:30:00.000Z", true),
    );
    expect(read("2026-03-29 02:30", "Europe/Belgrade")).toEqual(
      at("2026-03-29T01:30:00.000Z", true),
    );
    // Samoa had no 30 December 2011.
    expect(read("2011-12-30 12:00", "Pacific/Apia")?.skipped).toBe(true);
    expect(read("2026-03-08T02:30:00-05:00", "America/New_York")).toEqual(
      at("2026-03-08T07:30:00.000Z"),
    );
  });

  it("takes the first of two times that a clock change repeats", () => {
    expect(read("2026-11-01 01:30", "America/New_York")).toEqual(at("2026-11-01T05:30:00.000Z"));
    expect(read("2026-10-25 02:30", "Europe/Belgrade")).toEqual(at("2026-10-25T00:30:00.000Z"));
  });

  // Lord Howe Island moves its clocks by half an hour, and Lebanon at midnight.
  it.each(["America/New_York", "Europe/Belgrade", "Australia/Lord_Howe", "Asia/Beirut", "UTC"])(
    "agrees with the clocks of %s in every hour of a year",
    (timeZone) => {
      const format = new Intl.DateTimeFormat("sv-SE", {
        timeZone,
        dateStyle: "short",
        timeStyle: "medium",
      });
      const HALF_HOUR = 1_800_000;
      const start = Date.UTC(2026, 0, 1);
      const shown = new Map<string, number>();
      for (let step = 0; step < 2 * 24 * 365; step++) {
        const instant = start + step * HALF_HOUR;
        const text = format.format(instant);
        if (!shown.has(text)) shown.set(text, instant);
      }
      const wrong: string[] = [];
      for (let step = 48; step < 2 * 24 * 364; step++) {
        const text = new Date(start + step * HALF_HOUR)
          .toISOString()
          .slice(0, 19)
          .replace("T", " ");
        const parsed = parseTime(text, timeZone);
        const first = shown.get(text);
        if (parsed?.skipped !== (first === undefined)) wrong.push(text);
        else if (first !== undefined && parsed.time !== first) wrong.push(text);
      }
      expect(wrong).toEqual([]);
    },
  );
});

describe("parseCsv", () => {
  it("reads what the kit's csv() writes", () => {
    const rows = [
      ["user", "note"],
      ["Ann", 'said "hi", twice'],
      ["", " two\nlines "],
      ["Zoë", ""],
    ];
    const [header = [], ...body] = rows;
    expect(parseCsv(String(csv(header, body).value.body))).toEqual({ ok: true, records: rows });
  });

  it.each([
    [
      "a byte order mark and Windows line ends",
      "\uFEFFa,b\r\n1,2\r\n",
      [
        ["a", "b"],
        ["1", "2"],
      ],
    ],
    [
      "no line end after the last row",
      "a,b\n1,2",
      [
        ["a", "b"],
        ["1", "2"],
      ],
    ],
    ["a blank line, so that record N stays row N", "a\n\nb\n", [["a"], [""], ["b"]]],
    ["a quote inside a field", 'a 5" pipe,b\n', [['a 5" pipe', "b"]]],
    ["an empty quoted field at the end", 'a,""\n', [["a", ""]]],
    ["an empty text", "", []],
  ])("reads %s", (_, text, records) => {
    expect(parseCsv(text)).toEqual({ ok: true, records });
  });

  it("names the row whose quote does not close", () => {
    expect(parseCsv('a,b\n1,"2\n3,4\n')).toEqual({ ok: false, openRow: 2 });
  });
});
