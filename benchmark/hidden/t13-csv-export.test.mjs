import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { JOINED, OTHER, PUBLIC, entry } from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

const entries = [
  entry({
    project: JOINED,
    start: "2026-11-02T09:00:00Z",
    hours: 1.5,
    description: "Design, review",
  }),
  entry({
    user: OTHER,
    start: "2026-11-03T10:00:00Z",
    hours: 2,
    description: 'Said "hi"',
  }),
  entry({
    project: PUBLIC,
    start: "2026-11-01T08:00:00Z",
    hours: 0.25,
    description: "Plain",
  }),
  entry({ start: "2026-12-02T08:00:00Z", hours: 1, description: "December" }),
];
let twin;
before(async () => {
  twin = await openTwin({ seed: { entries } });
  await twin.install();
});
after(() => twin?.close());

test("the CSV lists November entries oldest first with RFC 4180 quoting", async () => {
  const { status, headers, body } = await twin.call(
    "/api/export.csv?start=2026-11-01&end=2026-11-30",
  );
  await check("read", () => {
    assert.equal(status, 200);
    assert.match(headers.get("content-type") ?? "", /^text\/csv/);
  });
  const lines = String(body)
    .split(/\r?\n/)
    .filter((line) => line !== "");
  await check("read", () =>
    assert.deepEqual(lines, [
      "date,user,project,description,hours",
      "2026-11-01,Mock User,Public Project,Plain,0.25",
      '2026-11-02,Mock User,Joined Project,"Design, review",1.50',
      '2026-11-03,Other User,,"Said ""hi""",2.00',
    ]),
  );
});

test("an empty range has only the header", async () => {
  const { body } = await twin.call(
    "/api/export.csv?start=2026-10-01&end=2026-10-31",
  );
  await check("read", () =>
    assert.deepEqual(
      String(body)
        .split(/\r?\n/)
        .filter((line) => line !== ""),
      ["date,user,project,description,hours"],
    ),
  );
});
