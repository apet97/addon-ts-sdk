import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  HIDDEN,
  JOINED,
  OTHER,
  PUBLIC,
  entry,
  near,
} from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

const entries = [
  entry({ project: JOINED, start: "2026-11-02T09:00:00Z", hours: 2.5 }),
  entry({
    user: OTHER,
    project: JOINED,
    start: "2026-11-03T09:00:00Z",
    hours: 1,
  }),
  entry({ project: PUBLIC, start: "2026-11-04T09:00:00Z", hours: 3.5 }),
  entry({ start: "2026-11-05T09:00:00Z", hours: 0.75 }),
  entry({ project: PUBLIC, start: "2026-11-30T23:00:00Z", hours: 0.5 }),
  entry({ project: JOINED, start: "2026-12-01T00:30:00Z", hours: 4 }),
  entry({
    user: OTHER,
    project: HIDDEN,
    start: "2026-10-31T23:30:00Z",
    hours: 2,
  }),
];
let twin;
before(async () => {
  twin = await openTwin({ seed: { entries } });
  await twin.install();
});
after(() => twin?.close());

const view = (start, end) =>
  twin.call(`/api/hours-by-project?start=${start}&end=${end}`);

test("hours per project for November, largest first", async () => {
  const { status, body } = await view("2026-11-01", "2026-11-30");
  await check("read", () => assert.equal(status, 200));
  await check("read", () => {
    assert.deepEqual(
      body.projects.map((row) => row.projectId),
      [PUBLIC, JOINED, null],
    );
    assert.deepEqual(
      body.projects.map((row) => row.projectName),
      ["Public Project", "Joined Project", "No project"],
    );
  });
  await check("time", () => {
    for (const [row, hours] of body.projects.map((row, index) => [
      row,
      [4, 3.5, 0.75][index],
    ]))
      assert.ok(
        near(row.hours, hours),
        `${row.projectName}: ${row.hours} != ${hours}`,
      );
  });
});

test("a one-day range counts only that day", async () => {
  const { body } = await view("2026-11-02", "2026-11-02");
  await check("time", () => {
    assert.equal(body.projects.length, 1);
    assert.equal(body.projects[0].projectId, JOINED);
    assert.ok(near(body.projects[0].hours, 2.5));
  });
});
