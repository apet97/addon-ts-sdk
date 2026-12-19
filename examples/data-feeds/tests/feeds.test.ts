import assert from "node:assert/strict";
import { test } from "node:test";
import { addon } from "../src/generated/addon.js";
import {
  FeedInputError,
  localDay,
  parseDefinition,
  queryOf,
  type FeedDefinition,
} from "../src/lib/feeds.js";
import type { DataTable } from "../src/lib/measure.js";
import { serialize } from "../src/lib/serialize.js";
import { entries, lab, random } from "./lab.js";

const input = {
  name: "Hours",
  metrics: "tracked_seconds, earned",
  by: "project,user",
  range: "last",
  days: 7,
  from: "",
  through: "",
  timeZone: "Asia/Tokyo",
  projects: "00000000000000000000a001",
  clients: "",
  users: "",
  format: "csv",
};

test("a definition is checked field by field", () => {
  const parsed = parseDefinition(input);
  assert.deepEqual(parsed.metrics, ["tracked_seconds", "earned"]);
  assert.deepEqual(parsed.by, ["project", "user"]);
  assert.deepEqual(parsed.where, { projects: ["00000000000000000000a001"] });
  assert.throws(
    () =>
      parseDefinition({
        ...input,
        metrics: "hours, earned, earned",
        by: "tag",
        range: "fixed",
        from: "2026-12-10",
        through: "2026-12-01",
        timeZone: "Mars/Olympus",
        projects: "not-an-id",
      }),
    (error: unknown) =>
      error instanceof FeedInputError &&
      ["metrics", "by", "through", "timeZone", "projects"].every(
        (field) => field in error.errors,
      ),
  );
});

test("a rolling feed ends today in its own time zone", () => {
  const feed = { ...parseDefinition(input) } as FeedDefinition;
  const now = Date.parse("2026-12-19T20:00:00Z");
  assert.equal(localDay(now, "Asia/Tokyo"), "2026-12-20");
  assert.deepEqual(queryOf(feed, now).period, {
    from: "2026-12-14",
    through: "2026-12-20",
    timeZone: "Asia/Tokyo",
  });
});

test("CSV quotes text, neutralises formulas and leaves unknown values empty", () => {
  const table: DataTable = {
    query: {
      metrics: ["earned"],
      by: ["project"],
      period: { from: "2026-12-01", through: "2026-12-01", timeZone: "UTC" },
    },
    rows: [
      {
        key: { project: "00000000000000000000a001" },
        names: { project: '=HYPERLINK("x"), "y"' },
        cells: [
          {
            metric: "earned",
            unit: "minor",
            currency: null,
            value: null,
            status: "unknown",
            reasons: ["hidden"],
          },
        ],
      },
    ],
    totals: [
      {
        metric: "earned",
        unit: "minor",
        currency: "EUR",
        value: -1250,
        status: "known",
        reasons: [],
      },
    ],
  };
  const { body, contentType } = serialize(table, "csv", { id: "f", name: "F" });
  assert.equal(contentType, "text/csv; charset=utf-8");
  assert.equal(
    body,
    "level,project,project_name,metric,unit,currency,value,status,reasons\r\n" +
      `row,00000000000000000000a001,"'=HYPERLINK(""x""), ""y""",earned,minor,,,unknown,hidden\r\n` +
      "total,,,earned,minor,EUR,-1250,known,\r\n",
  );
});

test("a member cannot define a feed, and a feed refuses an unknown format", async () => {
  const l = await lab(addon, { entries: entries(random(2), "2026-11-01", 3) });
  try {
    const refused = await l.clock.sendFromComponent("/actions/create", {
      method: "POST",
      body: {},
      role: "member",
    });
    assert.equal(refused.status, 403);
    const { url } = await l.create({
      from: "2026-11-01",
      through: "2026-11-03",
    });
    const target = new URL(url);
    target.searchParams.set("format", "xlsx");
    const answer = await l.app.fetchHandler(new Request(target));
    assert.equal(answer.status, 400);
    const csv = await l.pull(url, "csv");
    assert.equal(csv.headers.get("cache-control"), "no-store");
    assert.match(await csv.text(), /^level,project,project_name,metric,/);
  } finally {
    await l.close();
  }
});
