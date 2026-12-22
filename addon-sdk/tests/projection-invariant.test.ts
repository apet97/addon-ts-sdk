import { describe, expect, it, vi } from "vitest";
import { defineAddon, defineProjection } from "../src/define";
import {
  checkInvariants,
  formatInvariantReport,
  INVARIANT_PROJECTION,
  type CheckInvariantsOptions,
  type InvariantWorld,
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
const addon = defineAddon({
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
});

interface TwinEntry {
  readonly id: string;
  readonly userId: string;
  readonly billable?: boolean;
  readonly timeInterval: { readonly start: string; readonly end?: string | null };
}

const SEEDED = 205;
const HOUR = 3_600_000;
const seededStart = Date.UTC(2025, 10, 3, 9);

/** The entries that the latest steps touched, so a later step changes an entry that the table can already hold. */
const recent = (world: InvariantWorld) =>
  (world.clock.state.entries as TwinEntry[]).filter(({ id }) => !world.everyday(id)).slice(-8);
/** Clockify refuses a billable entry on the plan FREE. */
const canBill = (world: InvariantWorld) => world.setting.plan !== "FREE";
const twinNow = (world: InvariantWorld) => new Date(world.clock.now!()).toISOString();
/** The deleted entries of each run that a later step can restore. */
const deleted = new Map<number, string[]>();

async function send(
  world: InvariantWorld,
  userId: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const response = await world.userFetch(userId)(
    new Request(`${world.clock.url}/workspaces/${world.workspaceId}${path}`, {
      method,
      headers: { "x-api-key": "local", "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
  );
  if (!response.ok) throw new Error(`${method} ${path} returned ${response.status}.`);
  return response;
}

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
  steps: [
    {
      name: "a user logs an entry",
      weight: 3,
      async run(world) {
        const userId = world.random.pick(world.people())!;
        const start = Date.UTC(2026, 0, 1 + world.random.int(28), world.random.int(20));
        const response = await send(world, userId, "POST", "/time-entries", {
          start: new Date(start).toISOString(),
          end: new Date(start + (1 + world.random.int(14_400)) * 1000).toISOString(),
          billable: world.random.chance(0.5) && canBill(world),
          description: `Step ${world.random.int(1000)}`,
        });
        world.note(`${userId} logged ${((await response.json()) as TwinEntry).id}`);
      },
    },
    {
      name: "a user starts a timer",
      async run(world) {
        const userId = world.random.pick(world.people())!;
        const running = (world.clock.state.entries as TwinEntry[]).some(
          (entry) => entry.userId === userId && !entry.timeInterval.end,
        );
        if (running) return;
        const response = await send(world, userId, "POST", "/time-entries", {
          start: twinNow(world),
          description: "Timer",
        });
        world.note(`${userId} started ${((await response.json()) as TwinEntry).id}`);
      },
    },
    {
      name: "a user stops the timer",
      weight: 2,
      async run(world) {
        const timer = (world.clock.state.entries as TwinEntry[]).find(
          (entry) => !entry.timeInterval.end && !world.everyday(entry.id),
        );
        if (!timer) return;
        await send(world, timer.userId, "PATCH", `/user/${timer.userId}/time-entries`, {
          end: twinNow(world),
        });
        world.note(`${timer.userId} stopped ${timer.id}`);
      },
    },
    {
      name: "a user changes an entry",
      weight: 2,
      async run(world) {
        const entry = world.random.pick(recent(world).filter((item) => item.timeInterval.end));
        if (!entry) return;
        const start = Date.parse(entry.timeInterval.start);
        await send(world, entry.userId, "PUT", `/time-entries/${entry.id}`, {
          start: entry.timeInterval.start,
          end: new Date(start + (1 + world.random.int(14_400)) * 1000).toISOString(),
          billable: !entry.billable && canBill(world),
          description: `Changed ${world.random.int(1000)}`,
        });
        world.note(`changed ${entry.id}`);
      },
    },
    {
      name: "a user deletes an entry",
      weight: 2,
      async run(world) {
        const entry = world.random.pick(recent(world));
        if (!entry) return;
        await send(world, entry.userId, "DELETE", `/time-entries/${entry.id}`);
        deleted.set(world.seed, [...(deleted.get(world.seed) ?? []), entry.id]);
        world.note(`deleted ${entry.id}`);
      },
    },
    {
      name: "a user restores a deleted entry",
      async run(world) {
        const timeEntryId = deleted.get(world.seed)?.pop();
        if (!timeEntryId) return;
        const twin = world.clock as unknown as {
          act(change: string, input: { timeEntryId: string }): Promise<unknown>;
        };
        await twin.act("timeEntries.restore", { timeEntryId });
        world.note(`restored ${timeEntryId}`);
      },
    },
    {
      name: "an hour passes",
      async run(world) {
        world.note(`schedules: ${JSON.stringify(await world.runSchedules())}`);
      },
    },
  ],
  faults: [
    { kind: "webhook-lost" },
    { kind: "webhook-repeat" },
    { kind: "clockify-429", operation: "timeEntries.listForUser", retryAfter: 0 },
    { kind: "server-error", operation: "timeEntries.get" },
    { kind: "server-error", operation: "timeEntries.listForUser" },
    { kind: "partial-page", operation: "timeEntries.listForUser" },
    { kind: "repeat-page", operation: "timeEntries.listForUser" },
  ],
  faultRate: 0.5,
  runs: 8,
  length: 12,
};

async function check(bug: typeof planted.bug) {
  planted.bug = bug;
  deleted.clear();
  try {
    return await checkInvariants(options);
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

  it("catches a kit that drops deletes", async () => {
    const report = await check("deletes dropped");
    expect(report.failures).toMatchObject([{ invariant: INVARIANT_PROJECTION, phase: "settled" }]);
    expect(report.failures[0]!.message).toMatch(
      /^Projection entries differs from Clockify: it holds entry [0-9a-f]{24}, which Clockify does not have/,
    );
  });

  it("catches a kit in which an old version wins", async () => {
    const report = await check("an old version wins");
    expect(report.failures).toMatchObject([{ invariant: INVARIANT_PROJECTION, phase: "settled" }]);
    expect(report.failures[0]!.message).toMatch(
      /^Projection entries differs from Clockify: it holds \{[^}]*\}, but Clockify has \{/,
    );
  });
});
