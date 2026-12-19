import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  JOINED,
  MOCK_CLIENT,
  NORTHWIND,
  OTHER,
  PUBLIC,
  WEBSITE,
  entry,
  near,
  northwind,
} from "../grader/fixtures.mjs";
import { check, openTwin } from "../grader/twin.mjs";

const entries = [
  entry({ project: WEBSITE, start: "2026-11-02T09:00:00Z", hours: 3 }),
  entry({
    user: OTHER,
    project: WEBSITE,
    start: "2026-11-03T09:00:00Z",
    hours: 1,
  }),
  entry({ project: JOINED, start: "2026-11-04T09:00:00Z", hours: 2 }),
  entry({ project: PUBLIC, start: "2026-11-05T09:00:00Z", hours: 1.25 }),
  entry({ start: "2026-11-06T09:00:00Z", hours: 0.5 }),
  entry({ project: WEBSITE, start: "2026-12-06T09:00:00Z", hours: 9 }),
];
let twin;
before(async () => {
  twin = await openTwin({ seed: { ...northwind, entries } });
  await twin.install();
});
after(() => twin?.close());

test("hours per client, with a No client group", async () => {
  const { status, body } = await twin.call(
    "/api/client-hours?start=2026-11-01&end=2026-11-30",
  );
  await check("read", () => {
    assert.equal(status, 200);
    assert.deepEqual(
      body.clients.map((row) => [row.clientId, row.clientName]),
      [
        [NORTHWIND, "Northwind"],
        [MOCK_CLIENT, "Mock Client"],
        [null, "No client"],
      ],
    );
    [4, 2, 1.75].forEach((hours, index) =>
      assert.ok(near(body.clients[index].hours, hours)),
    );
  });
});
