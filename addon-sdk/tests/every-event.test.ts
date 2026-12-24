import { describe, expect, it, onTestFinished } from "vitest";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { defineAddon, deliveredEntry } from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { edgeWorkspace, everyEvent, openTwin } from "../src/testing";

const CHECK = "Check";

/** For each finished entry it saves a check of 10 minutes after it, and then marks the entry as billable. */
const checks = (looksFirst: boolean) =>
  defineAddon({
    key: "checks",
    name: "Checks",
    baseUrl: "https://checks.example",
    store: "sqlite",
    webhooks: (webhook) => ({
      entries: webhook({
        events: ["NEW_TIME_ENTRY", "TIMER_STOPPED"],
        uses: [
          "timeEntries.get",
          "timeEntries.createForUser",
          "timeEntries.listForUser",
          "timeEntries.update",
        ],
        async handler(ctx) {
          const entry = await deliveredEntry(ctx.clockify, ctx);
          if (!entry?.timeInterval.end || entry.description === CHECK) return;
          const start = entry.timeInterval.end;
          const end = new Date(Date.parse(start) + 600_000).toISOString();
          const near = await ctx.clockify.timeEntries.listForUser({
            userId: entry.userId,
            "page-size": 200,
          });
          const found = near.some(
            (other) => other.description === CHECK && other.timeInterval.start === start,
          );
          if (!looksFirst || !found)
            await ctx.clockify.timeEntries.createForUser({
              userId: entry.userId,
              body: { start, end, description: CHECK },
            });
          await ctx.clockify.timeEntries.update({
            timeEntryId: entry.id,
            body: { start: entry.timeInterval.start, end: start, billable: true },
          });
        },
      }),
      clients: webhook({
        events: "NEW_CLIENT",
        uses: ["tags.create"],
        async handler(ctx) {
          await ctx.clockify.tags.create({ name: `After ${String(ctx.payload.name)}` });
        },
      }),
    }),
    jobs: (job) => ({
      sweep: job({
        every: "hour",
        uses: ["tags.create"],
        async run(ctx) {
          await ctx.clockify.tags.create({ name: "Swept" });
        },
      }),
    }),
  });

const events = [
  { event: "NEW_TIME_ENTRY", path: "/webhooks/new-time-entry", payload: {} },
  { event: "NEW_CLIENT", path: "/webhooks/new-client", payload: { id: "none", name: "Example" } },
];

const answers = (looksFirst: boolean, jobs = false) =>
  everyEvent(
    async (transport) => {
      const twin = await openTwin({
        addon: checks(looksFirst),
        emulate: emulateAddon,
        emulator: { ...edgeWorkspace("2026-06-01") },
        env: { onError: () => undefined },
        database: async () => {
          const db = createSqliteDatabase(":memory:");
          return { db, close: () => db.close() };
        },
        transport,
      });
      onTestFinished(() => twin.close());
      return twin;
    },
    events,
    { jobs },
  );

describe("everyEvent", () => {
  it("holds what each change of an entry, another event and the scheduled jobs cause", async () => {
    const first = await answers(true, true);
    expect(first).toEqual(await answers(true, true));
    expect(first).toMatchObject({
      "an entry over two midnights is saved": [
        expect.stringMatching(/^POST .*"start":"2026-05-31T17:45:00/),
        expect.stringMatching(/^PUT .*\/\{new\} .*"billable":true/),
      ],
      "that entry is deleted": "nothing",
      "the running timer is stopped": [
        expect.stringMatching(/^POST /),
        expect.stringMatching(/^PUT /),
      ],
      "a timer is started": "nothing",
      "NEW_CLIENT about a record of the workspace": [expect.stringContaining('{"name":"After ')],
      "the scheduled jobs run": [expect.stringContaining('{"name":"Swept"}')],
      "after a write that failed": "the same",
    });
    expect(first).not.toHaveProperty("errors");
  });

  it("shows what an add-on does twice when its last write failed and the event comes again", async () => {
    const { "after a write that failed": again } = await answers(false);
    const { "an entry over two midnights is saved": saved } = again as Record<string, string[]>;
    expect(saved!.filter((line) => line.startsWith("POST "))).toHaveLength(2);
  });
});
