import assert from "node:assert/strict";
import { test } from "node:test";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { RateLimitError } from "@apet97/clockify115-sdk/errors";
import spec from "../addon.spec.json" with { type: "json" };
import handler from "../src/handlers/webhooks.entries.js";
import { TAG } from "../src/lib/flags.js";

/** Clockify's own rate-limit refusal, which it answers before applying the write. Retry-After 0 keeps the test fast. */
const refusal = () =>
  new RateLimitError({
    statusCode: 429,
    body: { message: "Too many requests!", code: 429 },
    rawResponse: new Response(null, {
      status: 429,
      headers: { "Retry-After": "0" },
    }),
  });

test("the tag create and the entry update Clockify refused for its own rate limit are sent again", async () => {
  const db = createSqliteDatabase(":memory:");
  for (const statement of spec.migrations[0]!.statements)
    await db.run(sql(statement, []));
  const entry = {
    id: "e1",
    userId: "u1",
    description: "Night shift",
    billable: true,
    projectId: null,
    taskId: null,
    tagIds: [] as string[],
    customFieldValues: [],
    type: "REGULAR",
    timeInterval: {
      start: "2026-12-14T08:00:00Z",
      end: "2026-12-14T20:00:00Z",
    },
  };
  const sent: string[] = [];
  const once =
    <T>(kind: string, value: () => T) =>
    async () => {
      sent.push(kind);
      if (sent.filter((name) => name === kind).length === 1) throw refusal();
      return value();
    };
  const tags: { id: string; name: string }[] = [];
  const clockify = {
    tags: {
      list: async () => tags,
      create: once("tags.create", () => {
        tags.push({ id: "t1", name: TAG });
        return { id: "t1", name: TAG };
      }),
    },
    timeEntries: {
      get: async () => entry,
      update: once("timeEntries.update", () => {
        entry.tagIds = ["t1"];
        return { ...entry };
      }),
    },
  };
  await handler({
    db,
    clockify,
    event: "TIME_ENTRY_UPDATED",
    workspaceId: "w1",
    payload: { id: "e1" },
    settings: { thresholdHours: 10 },
  } as unknown as Parameters<typeof handler>[0]);
  assert.deepEqual(sent, [
    "tags.create",
    "tags.create",
    "timeEntries.update",
    "timeEntries.update",
  ]);
  await db.close();
});

test("a refusal whose pause would outlive the delivery's deadline fails the delivery", async () => {
  const db = createSqliteDatabase(":memory:");
  for (const statement of spec.migrations[0]!.statements)
    await db.run(sql(statement, []));
  let creates = 0;
  const clockify = {
    tags: {
      list: async () => [],
      create: async () => {
        creates++;
        throw new RateLimitError({
          statusCode: 429,
          body: { message: "Too many requests!", code: 429 },
          rawResponse: new Response(null, {
            status: 429,
            headers: { "Retry-After": "60" },
          }),
        });
      },
    },
    timeEntries: {
      get: async () => ({
        id: "e1",
        userId: "u1",
        tagIds: [],
        timeInterval: {
          start: "2026-12-14T08:00:00Z",
          end: "2026-12-14T20:00:00Z",
        },
      }),
    },
  };
  const started = Date.now();
  await assert.rejects(
    async () =>
      handler({
        db,
        clockify,
        event: "TIME_ENTRY_UPDATED",
        workspaceId: "w1",
        payload: { id: "e1" },
        settings: { thresholdHours: 10 },
      } as unknown as Parameters<typeof handler>[0]),
    RateLimitError,
  );
  assert.equal(creates, 1);
  assert.ok(Date.now() - started < 15_000);
  await db.close();
});
