import { describe, expect, it } from "vitest";
import { action, defineAddon, job } from "../src/define";
import {
  checkInvariants,
  formatInvariantReport,
  INVARIANT_JOB_PROGRESS,
  type InvariantStep,
} from "../src/testing";

const start: InvariantStep = {
  name: "start",
  async run(world) {
    const reply = (await (await world.action("/actions/start")).json()) as { subjectId: string };
    await world.finished(reply.subjectId);
  },
};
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
    },
    jobs: {
      import: job({
        async run(ctx) {
          if (reports) await ctx.progress({ done: 3, total: 3 });
        },
      }),
    },
  });
}

const check = (built: ReturnType<typeof addon>, steps = [start]) =>
  checkInvariants({ addon: built, invariants: [], steps, runs: 2, length: 1 });

describe("the progress rule of checkInvariants", () => {
  it("fails for a page that asks for an ID that no job reports, and says what to give", async () => {
    const report = await check(addon(() => "migration-1"));
    expect(report.failures.map(({ invariant }) => invariant)).toEqual([INVARIANT_JOB_PROGRESS]);
    expect(formatInvariantReport(report)).toContain(
      '/components/import asks jobs.progress for "migration-1", but no job reported its progress under such an ID. ' +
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
