import { describe, expect, it } from "vitest";
import { action, defineAddon, job } from "../src/define";
import {
  checkInvariants,
  formatInvariantReport,
  INVARIANT_JOB_PROGRESS,
  type InvariantStep,
  type InvariantWorld,
} from "../src/testing";
import { bareWorld } from "./bare-world";

/** A step that starts a job and waits for its end. */
const press = (name: string): InvariantStep => ({
  name,
  async run(world) {
    const reply = (await (await world.action(`/actions/${name}`)).json()) as { subjectId: string };
    await world.finished(reply.subjectId);
  },
});
const start = press("start");
const wait: InvariantStep = { name: "wait", run: () => undefined };

/** An add-on whose page asks for the progress of `asked`, and whose job reports under `import:csv`. */
function addon(asked: (() => string) | undefined, reports = true) {
  return defineAddon({
    key: "progress-fixture",
    name: "Progress fixture",
    baseUrl: "https://progress.example",
    store: "sqlite",
    components: (component) => ({
      import: component.sidebar({
        async handler(ctx) {
          const progress = asked && (await ctx.jobs.progress(asked()));
          return progress ? `${progress.done} rows` : "Not started";
        },
      }),
    }),
    actions: {
      start: action({ handler: (ctx) => ctx.jobs.start("import", { subjectId: "import:csv" }) }),
      sync: action({ handler: (ctx) => ctx.jobs.start("sync", { subjectId: "sync:clients" }) }),
    },
    jobs: {
      import: job({
        async run(ctx) {
          if (reports) await ctx.progress({ done: 3, total: 3 });
        },
      }),
      // A job that reports once for each row, in a workspace without rows.
      sync: job({ run: () => undefined }),
    },
  });
}

const check = (built: ReturnType<typeof addon>, steps = [start]) =>
  checkInvariants({ ...bareWorld, addon: built, invariants: [], steps, runs: 2, length: 1 });

describe("the progress rule of checkInvariants", () => {
  it("fails for a page that asks for an ID that no job reports, and says what to give", async () => {
    const report = await check(addon(() => "migration-1"));
    expect(report.failures.map(({ invariant }) => invariant)).toEqual([INVARIANT_JOB_PROGRESS]);
    expect(formatInvariantReport(report)).toContain(
      '/components/import asks jobs.progress for "migration-1", but no job has such an ID. ' +
        'The jobs reported under "import:csv". Give jobs.progress the subjectId of the jobs.start call.',
    );
  });

  it("holds for the subject of the job, also when the page asks for others", async () => {
    let calls = 0;
    const right = await check(addon(() => "import:csv"));
    expect(right.ok, formatInvariantReport(right)).toBe(true);
    const some = await check(addon(() => (calls++ % 2 ? "import:csv" : "import:other")));
    expect(some.ok, formatInvariantReport(some)).toBe(true);
  });

  it("holds for the subject of a job that had nothing to report, once a step starts it", async () => {
    const page = () => addon(() => "sync:clients");
    // Long enough for a run that takes both steps, so that another job reports.
    const both = (steps: InvariantStep[]) =>
      checkInvariants({ ...bareWorld, addon: page(), invariants: [], steps, runs: 3, length: 6 });
    const started = await both([start, press("sync")]);
    expect(started.ok, formatInvariantReport(started)).toBe(true);
    expect(formatInvariantReport(await both([start]))).toContain(
      "If the ID is right, add a step that starts its job.",
    );
  });

  it("opens the pages itself, past the suite's transport and the faults that wait", async () => {
    const built = defineAddon({
      key: "progress-fixture",
      name: "Progress fixture",
      baseUrl: "https://progress.example",
      store: "sqlite",
      components: (component) => ({
        import: component.sidebar({
          uses: ["tags.list"],
          async handler(ctx) {
            await ctx.clockify.tags.list();
            await ctx.jobs.progress("migration-1");
            return "ok";
          },
        }),
      }),
      actions: {
        start: action({ handler: (ctx) => ctx.jobs.start("import", { subjectId: "import:csv" }) }),
      },
      jobs: { import: job({ run: (ctx) => ctx.progress({ done: 3, total: 3 }) }) },
    });
    const run = (extra: object) =>
      checkInvariants({
        ...bareWorld,
        addon: built,
        invariants: [],
        runs: 1,
        length: 1,
        steps: [start],
        ...extra,
      });
    for (const extra of [
      { transport: () => Promise.reject(new TypeError("fetch failed")) },
      {
        invariants: [
          {
            name: "a fault waits",
            description: "The add-on's next reads fail.",
            check(world: InvariantWorld) {
              world.clock.inject({ kind: "server-error", operation: "tags.list", remaining: 49 });
              world.compared(1, "a fault");
            },
          },
        ],
      },
    ])
      expect((await run(extra)).failures.map(({ invariant }) => invariant)).toEqual([
        INVARIANT_JOB_PROGRESS,
      ]);
  });

  it("checks what a job asks by itself, also when the page asks for the right ID", async () => {
    const built = defineAddon({
      key: "progress-fixture",
      name: "Progress fixture",
      baseUrl: "https://progress.example",
      store: "sqlite",
      components: (component) => ({
        import: component.sidebar({
          async handler(ctx) {
            await ctx.jobs.progress("import:csv");
            return "ok";
          },
        }),
      }),
      actions: {
        start: action({ handler: (ctx) => ctx.jobs.start("import", { subjectId: "import:csv" }) }),
      },
      jobs: {
        import: job({
          async run(ctx) {
            await ctx.progress({ done: 3, total: 3 });
            await ctx.jobs.progress("migration-1");
          },
        }),
      },
    });
    expect(formatInvariantReport(await check(built))).toContain(
      'job import asks jobs.progress for "migration-1", but no job has such an ID.',
    );
  });

  it("says nothing when no job reported or no page asked", async () => {
    for (const report of [
      await check(
        addon(() => "migration-1"),
        [wait],
      ),
      await check(addon(() => "migration-1", false)),
      await check(addon(undefined)),
    ])
      expect(report.ok, formatInvariantReport(report)).toBe(true);
  });
});
