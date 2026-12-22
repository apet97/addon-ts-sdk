import { describe, expect, it, vi } from "vitest";
import { defineAddon, defineProjection } from "../src/define";
import { sql, type SqlDatabase } from "../src/stores/sql";
import {
  checkInvariants,
  formatInvariantReport,
  INVARIANT_PROJECTION,
  timeEntryFaults,
  timeEntrySteps,
  type CheckInvariantsOptions,
} from "../src/testing";
import { bareWorld } from "./bare-world";

/** The bug that the rule of every write has in this test. The shipped rule has no such switch. */
const planted = vi.hoisted(() => ({
  bug: undefined as "deletes dropped" | "an old version wins" | undefined,
}));

vi.mock("../src/define/projection-rules", async (original) => {
  const rules = await original<typeof import("../src/define/projection-rules")>();
  const decide: typeof rules.decide = (stored, seen) => {
    // An entry that Clockify no longer has stays in the table.
    if (planted.bug === "deletes dropped" && seen.kind === "absent") return { kind: "keep" };
    // The stored row stays when a newer read of the entry differs.
    if (planted.bug === "an old version wins" && stored?.gone === false && seen.kind === "present")
      return { kind: "keep" };
    return rules.decide(stored, seen);
  };
  return { ...rules, decide };
});

/** An add-on that only declares a projection. It has no rule, no settle and no handler of its own. */
const declaration = {
  key: "projection-fixture",
  name: "Projection fixture",
  baseUrl: "https://projection.example",
  store: "sqlite",
  projections: [
    defineProjection({
      name: "entries",
      source: "timeEntries",
      fields: ["projectId", "taskId", "billable", "description"],
      running: true,
    }),
  ],
} as const;
const addon = defineAddon(declaration);

/** An entry that only the older table of the upgrade test has. */
const OLD = "0000000000000000e1000000";
const SEEDED = 205;
const HOUR = 3_600_000;
const seededStart = Date.UTC(2025, 10, 3, 9);

const options: CheckInvariantsOptions = {
  addon,
  invariants: [],
  emulator: {
    // More entries than one page of 200, so the reconcile's list has a second page that a fault can break.
    seed: {
      entries: Array.from({ length: SEEDED }, (_, index) => ({
        id: (0xe0000000 + index).toString(16).padStart(24, "0"),
        description: "Earlier work",
        timeInterval: {
          start: new Date(seededStart + index * HOUR).toISOString(),
          end: new Date(seededStart + index * HOUR + 60_000 * (index + 1)).toISOString(),
        },
      })),
    },
  },
  steps: timeEntrySteps,
  faults: timeEntryFaults,
  faultRate: 0.5,
  runs: 8,
  length: 12,
};

async function check(bug: typeof planted.bug, world: typeof bareWorld = {}) {
  planted.bug = bug;
  try {
    return await checkInvariants({ ...options, ...world });
  } finally {
    planted.bug = undefined;
  }
}

describe("the rule that every declared projection gets", { timeout: 240_000 }, () => {
  it("holds for the kit after webhooks, faults and reconciles in any order", async () => {
    const report = await check(undefined);
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  it("names the check of the projections when an error ends it", async () => {
    const report = await checkInvariants({
      ...bareWorld,
      addon,
      invariants: [],
      steps: [
        {
          name: "the check will fail",
          run({ clock }) {
            clock.clearFaults = () => {
              throw new Error("no answer");
            };
          },
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.failures).toMatchObject([
      { phase: "settled", message: "no answer (during the check of the projections)" },
    ]);
  });

  it("reconciles before the add-on's settled rules, so a rule on the rows needs no settle of its own", async () => {
    const entries = addon.definition.projections![0]!;
    const report = await checkInvariants({
      ...options,
      steps: timeEntrySteps.filter(({ name }) => name === "a user logs an entry"),
      faults: [{ kind: "webhook-lost" }],
      faultRate: 1,
      length: 2,
      runs: 2,
      settled: [
        {
          name: "the add-on's rows are complete",
          async check(world) {
            const rows = await entries.rows(world);
            const held = (world.clock.state.entries as unknown[]).length;
            world.compared(held, "an entry");
            return rows.length === held ? undefined : `${rows.length} rows for ${held} entries.`;
          },
        },
      ],
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  it("drops a lost delivery that is still queued, so a settled rule can change an entry", async () => {
    const entries = addon.definition.projections![0]!;
    const log = timeEntrySteps.find(({ name }) => name === "a user logs an entry")!;
    const report = await checkInvariants({
      ...bareWorld,
      addon,
      invariants: [],
      // No step sends an event, so the fault is still queued after the last one.
      steps: [{ name: "nothing happens", run: () => undefined }],
      faults: [{ kind: "webhook-lost" }],
      faultRate: 1,
      settled: [
        {
          name: "a new entry is in the table at once",
          async check(world) {
            const before = (await entries.rows(world)).length;
            await log.run(world);
            const after = (await entries.rows(world)).length;
            world.compared(1, "a new entry");
            return after === before + 1
              ? undefined
              : `The table had ${before} rows and has ${after}.`;
          },
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  it("waits for a reconcile that the add-on starts itself, before an hour passes", async () => {
    const report = await checkInvariants({
      ...options,
      addon: defineAddon({
        ...declaration,
        onInstalled: {
          async handler(ctx) {
            const { job } = declaration.projections[0];
            await ctx.jobs.start(job, { subjectId: job });
          },
        },
      }),
      setup: ({ clock }) =>
        clock.inject({
          kind: "server-error",
          operation: "timeEntries.listForUser",
          remaining: 1,
        }),
      runs: 3,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  it("upgrades an add-on whose migration moves an older table into the projection", async () => {
    const ids = async (db: SqlDatabase) =>
      (await db.run(sql("SELECT id FROM entries WHERE user_id = '' ORDER BY id"))).map(
        ({ id }) => id,
      );
    const report = await checkInvariants({
      ...options,
      runs: 1,
      addon: defineAddon({
        ...declaration,
        migrations: [
          { version: 1, statements: ["CREATE TABLE old (workspace_id TEXT NOT NULL, id TEXT)"] },
          {
            version: 2,
            statements: [
              "INSERT INTO entries (workspace_id, id, user_id, started_at, billable, description, observed_at, gone) SELECT workspace_id, id, '', 1, 0, '', 0, 0 FROM old",
              "DROP TABLE old",
            ],
          },
        ],
      }),
      upgrade: {
        from: 1,
        before: ({ db, clock }) =>
          db.run(sql("INSERT INTO old (workspace_id, id) VALUES (?, ?)", [clock.workspaceId, OLD])),
        invariants: [
          {
            name: "the migration keeps the row",
            async check(world) {
              expect(await ids(world.db)).toEqual([OLD]);
              world.compared(1, "a row of the older table");
            },
          },
        ],
      },
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  it("catches a kit that drops deletes", async () => {
    const report = await check("deletes dropped", bareWorld);
    expect(report.failures).toMatchObject([{ invariant: INVARIANT_PROJECTION, phase: "settled" }]);
    expect(report.failures[0]!.message).toMatch(
      /^Projection entries differs from Clockify: it holds entry [0-9a-f]{24}, which Clockify does not have/,
    );
  });

  it("catches a kit in which an old version wins", async () => {
    const report = await check("an old version wins", bareWorld);
    expect(report.failures).toMatchObject([{ invariant: INVARIANT_PROJECTION, phase: "settled" }]);
    expect(report.failures[0]!.message).toMatch(
      /^Projection entries differs from Clockify: it holds \{[^}]*\}, but Clockify has \{/,
    );
  });
});
