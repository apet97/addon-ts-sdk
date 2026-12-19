import { describe, expect, it } from "vitest";
import { defineAddon, job } from "../src/define";
import { checkInvariants, defineInvariants, type InvariantWorld } from "../src/testing";

const base = { key: "busy-reader", name: "Busy reader", baseUrl: "https://busy.example" };
const ENTRY = "000000000000000000001201";

/** Each scheduled run's status, per run of the harness. */
const outcomes = new WeakMap<object, string[]>();
const statuses = (world: InvariantWorld) => {
  let list = outcomes.get(world.clock);
  if (!list) outcomes.set(world.clock, (list = []));
  return list;
};

const schedules = defineInvariants({
  invariants: [
    {
      name: "every scheduled run succeeds",
      check: (world) =>
        statuses(world).find((status) => status !== "succeeded") &&
        `A run ended ${statuses(world).join(", ")}.`,
    },
  ],
  steps: [
    {
      name: "the hourly schedule runs",
      async run(world) {
        for (const { status } of await world.runSchedules()) statuses(world).push(status);
      },
    },
  ],
  runs: 1,
  length: 4,
});

describe("checkInvariants and the Clockify twin", { timeout: 60_000 }, () => {
  it("lets virtual time pass between steps, so the twin's per-second rate limit applies per step", async () => {
    const addon = defineAddon({
      ...base,
      store: "sqlite",
      jobs: {
        read: job({
          every: "hour",
          concurrency: "one-per-job",
          uses: ["workspaces.get"],
          async run(ctx) {
            // 30 reads a run: four runs exceed the add-on token's 50 requests a second.
            for (let call = 0; call < 30; call++) await ctx.clockify.workspaces.get();
            return "done";
          },
        }),
      },
    });
    const report = await checkInvariants({ addon, ...schedules });
    expect(report.failures).toEqual([]);
  });

  it("names the operation the twin has no recording for in the failure trace", async () => {
    const addon = defineAddon({
      ...base,
      store: "sqlite",
      jobs: {
        tag: job({
          every: "hour",
          concurrency: "one-per-job",
          uses: ["tags.list", "timeEntries.get", "timeEntries.update"],
          async run(ctx) {
            const [tag] = await ctx.clockify.tags.list({});
            const entry = await ctx.clockify.timeEntries.get({ timeEntryId: ENTRY });
            await ctx.clockify.timeEntries.update({
              timeEntryId: ENTRY,
              body: {
                start: entry.timeInterval.start!,
                end: entry.timeInterval.end!,
                tagIds: [tag!.id!],
              },
            });
            return "tagged";
          },
        }),
      },
    });
    const report = await checkInvariants({ addon, ...schedules, length: 1 });
    expect(report.ok).toBe(false);
    expect(report.failures[0]?.trace).toContain(
      `twin has no recording for timeEntries.update (PUT /workspaces/000000000000000000000001/time-entries/${ENTRY})`,
    );
  });
});
