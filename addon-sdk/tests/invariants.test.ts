import { Server } from "node:net";
import { describe, expect, it, vi } from "vitest";
import {
  dayWindow,
  defineAddon,
  entryHours,
  job,
  json,
  timeEntriesIn,
  webhook,
} from "../src/define";
import { sql } from "../src/stores/sql";
import { html } from "../src/ui/blocks";
import { createSqliteDatabase } from "../src/stores/sqlite";
import {
  checkInvariants,
  defineInvariants,
  formatInvariantReport,
  INVARIANT_UNINSTALL_DATA,
  type InvariantActor,
  type CheckInvariantsOptions,
  type InvariantWorld,
} from "../src/testing";
import { bareWorld } from "./bare-world";

const OTHER = "0000000000000000000000c7";
const PROJECT = "0000000000000000000000a1";
const TASK = "0000000000000000000000a2";
/** The four repeats of a refused delivery that Clockify documents: the first three as measured, then one after 72 hours. */
const DOCUMENTED_RETRY_MS = [60_000, 660_000, 1_860_000, 259_200_000];
const base = {
  key: "invariant-harness",
  name: "Invariant harness",
  baseUrl: "https://harness.example",
};

const addon = defineAddon({
  ...base,
  actions: (action) => ({
    who: action({
      async handler(ctx) {
        const seen =
          ((await ctx.storage.get("people", "seen"))?.value as string[] | undefined) ?? [];
        await ctx.storage.put("people", "seen", [...seen, ctx.userId]);
        return json({ userId: ctx.userId });
      },
    }),
    tags: action({
      uses: ["tags.list"],
      async handler(ctx) {
        return json({ count: (await ctx.clockify.tags.list()).length });
      },
    }),
  }),
});

/** The people the `who` action stored, read from the add-on's database. */
async function seen(world: InvariantWorld): Promise<string[]> {
  const rows = await world.db.run(
    sql(
      "SELECT value_json FROM clockify_addon_data WHERE workspace_id = ? AND collection = 'people'",
      [world.workspaceId],
    ),
  );
  return rows.length ? (JSON.parse(String(rows[0]!.value_json)) as string[]) : [];
}

describe("checkInvariants", { timeout: 60_000 }, () => {
  it("checks the rules after the job that the installation starts", async () => {
    const setup = defineAddon({
      ...base,
      store: "sqlite",
      onInstalled: { start: "setup" },
      jobs: {
        setup: job({
          async run(ctx) {
            await ctx.sleep(300);
            await ctx.storage.put("people", "seen", ["setup"]);
          },
        }),
      },
    });
    const report = await checkInvariants({
      addon: setup,
      runs: 1,
      length: 0,
      steps: [{ name: "nothing", run: () => undefined }],
      invariants: [
        { name: "the set-up is done", check: async (world) => (await seen(world)).length === 1 },
      ],
    });
    expect(report.failures).toEqual([]);
  });

  it.each(["node", "worker"] as const)(
    "checks an add-on with the memory store on %s",
    async (runtime) => {
      const forgets = defineAddon({
        ...base,
        runtime,
        store: "memory",
        actions: (action) => ({
          save: action({
            async handler(ctx) {
              await ctx.storage.put("people", "last", ctx.userId);
              return json({ saved: true });
            },
          }),
        }),
      });
      const report = await checkInvariants({
        ...bareWorld,
        addon: forgets,
        invariants: [],
        steps: [{ name: "save", run: async (world) => void (await world.action("/actions/save")) }],
        runs: 1,
      });
      expect(report.ok, formatInvariantReport(report)).toBe(true);
    },
  );

  it("fails the run at once when a step calls an action, a view or a page that the add-on does not declare", async () => {
    const routed = defineAddon({
      ...base,
      actions: (action) => ({
        save: action({ handler: () => json({ saved: true }) }),
        item: action({ path: "/api/items/:id/close", handler: () => json({ closed: true }) }),
      }),
      views: (view) => ({ list: view({ handler: () => json([]) }) }),
      components: (component) => ({
        board: component.sidebar({ label: "Board", handler: () => html`<p>Board</p>` }),
      }),
    });
    const played = (run: (world: InvariantWorld) => unknown) =>
      checkInvariants({
        ...bareWorld,
        addon: routed,
        runs: 1,
        length: 1,
        steps: [{ name: "a call", run: async (world) => void (await run(world)) }],
        invariants: [{ name: "a rule", check: (world) => void world.compared(1, "nothing") }],
      });
    const message = async (run: (world: InvariantWorld) => unknown) =>
      (await played(run)).failures.map((failure) => failure.message).join();

    const actions = "Its actions: /actions/save, /api/items/:id/close.";
    expect(await message((world) => world.action("/actions/sav"))).toContain(
      `POST /actions/sav is no action of the add-on. ${actions}`,
    );
    expect(await message((world) => world.action("/views/list"))).toContain(actions);
    expect(await message((world) => world.action("/api/items/7"))).toContain(actions);
    expect(
      await message((world) => world.clock.sendFromComponent("/actions/sav", { method: "POST" })),
    ).toContain(actions);
    const views = "is no page or view of the add-on. Its pages and views: ";
    expect(await message((world) => world.clock.sendFromComponent("/views/lst?page=2"))).toContain(
      `GET /views/lst ${views}`,
    );
    const page = await message((world) => world.clock.sendComponent("/components/bord"));
    expect(page).toContain(`GET /components/bord ${views}`);
    expect(page).toContain("/components/board");
    expect(page).toContain("/views/list");

    const statuses: number[] = [];
    const report = await played(async (world) => {
      for (const answer of [
        world.action("/actions/save"),
        world.action("/api/items/7/close?again=1"),
        world.clock.sendFromComponent("/views/list?page=2"),
        world.clock.sendComponent("/components/board"),
        world.clock.sendFromComponent("/manifest"),
      ])
        statuses.push((await answer).status);
    });
    expect(report.failures).toEqual([]);
    expect(statuses).toEqual([200, 200, 200, 200, 200]);
  });

  it("acts as roster members, restarts on the same database, lets time pass and stands between the add-on and Clockify", async () => {
    const calls: string[] = [];
    const setups: number[] = [];
    const removed: number[] = [];
    const instances = new Set<unknown>();
    const suite = defineInvariants({
      emulator: (seed: number) => ({
        seed: {
          users: [
            {
              id: OTHER,
              name: `Member ${seed}`,
              email: "member@example.com",
              status: "ACTIVE",
              roles: [],
            },
          ],
        },
      }),
      setup(world) {
        setups.push(world.seed);
      },
      async transport(request, next) {
        calls.push(new URL(request.url).pathname);
        return next(request);
      },
      invariants: [
        {
          name: "only the owner and the other member act",
          async check(world) {
            instances.add(world.app);
            const people = await seen(world);
            world.compared(people.length, "a person who acted");
            if (people.some((id) => id !== world.clock.userId && id !== OTHER))
              return `Unknown actor in ${people.join(", ")}.`;
            return undefined;
          },
        },
      ],
      removed: [
        {
          name: "removal is checked once per run",
          check(world) {
            world.compared(1, "a removal");
            removed.push(world.seed);
          },
        },
      ],
      steps: [
        {
          name: "the owner and another member act, the process dies and time passes",
          async run(world) {
            const owner = (await (await world.action("/actions/who")).json()) as { userId: string };
            const other = (await (
              await world.action("/actions/who", {}, { user: OTHER })
            ).json()) as { userId: string };
            expect(owner.userId).toBe(world.clock.userId);
            expect(other.userId).toBe(OTHER);
            const before = world.app;
            await world.restart({ crash: true, laterMs: 60_000 });
            expect(world.app).not.toBe(before);
            await world.advance(1_000);
            // The new process works on what the old one stored.
            expect((await world.action("/actions/who")).status).toBe(200);
            expect(await seen(world)).toEqual([owner.userId, OTHER, owner.userId]);
            const tags = await world.action("/actions/tags");
            expect(tags.status).toBe(200);
          },
        },
      ],
      runs: 2,
      length: 1,
    });
    const report = await checkInvariants({
      ...bareWorld,
      addon,
      ...suite,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(setups).toEqual([1, 2]);
    expect(removed).toEqual([1, 2]);
    expect(calls.some((path) => path.endsWith("/tags"))).toBe(true);
    expect(instances.size).toBeGreaterThan(2);
  });

  it("signs an action of another person with the role that the workspace gives them", async () => {
    const ADMIN = "0000000000000000000000c8";
    const person = (id: string, roles: string[]) => ({
      id,
      name: id,
      email: `${id}@example.com`,
      status: "ACTIVE",
      roles: roles.map((role) => ({ role })),
    });
    const report = await checkInvariants({
      addon: defineAddon({
        ...base,
        actions: (action) => ({
          close: action({ accessLevel: "ADMINS", handler: () => json({ closed: true }) }),
        }),
      }),
      emulator: { seed: { users: [person(OTHER, []), person(ADMIN, ["WORKSPACE_ADMIN"])] } },
      invariants: [],
      steps: [
        {
          name: "a member and an admin close the week",
          async run(world) {
            const status = async (as: InvariantActor) =>
              (await world.action("/actions/close", {}, as)).status;
            expect(await status({ user: OTHER })).toBe(403);
            expect(await status({ user: ADMIN })).toBe(200);
            expect(await status({ role: "admin" })).toBe(200);
            await expect(status({ user: OTHER, role: "admin" })).rejects.toThrow(/holds the role/);
          },
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  it("names the place of an error that no rule reports", async () => {
    const broken = () => {
      throw new Error("It broke.");
    };
    const stored = defineAddon({
      ...base,
      migrations: [1, 2].map((version) => ({
        version,
        statements: [`CREATE TABLE kept_${version} (workspace_id TEXT NOT NULL)`],
      })),
    });
    for (const [phase, options] of [
      ["setup", { setup: broken }],
      ["step", { steps: [{ name: "breaks", run: broken }] }],
      ["settle", { settle: broken }],
      ["upgrade", { upgrade: { from: 1, before: broken } }],
    ] as const) {
      const report = await checkInvariants({
        addon: stored,
        invariants: [],
        steps: [{ name: "nothing", run: () => undefined }],
        runs: 1,
        length: 1,
        ...options,
      });
      expect(report.failures).toMatchObject([
        {
          invariant: "the run completes",
          phase,
          message: expect.stringMatching(/^It broke\. \(during /),
        },
      ]);
      expect(formatInvariantReport(report)).toContain(`failed in ${phase}`);
    }
  });

  it("reports a rule checked after removal by name", async () => {
    const report = await checkInvariants({
      ...bareWorld,
      addon,
      ...defineInvariants({
        invariants: [],
        removed: [{ name: "nothing is left", check: () => "Something is left." }],
        steps: [{ name: "nothing happens", run() {} }],
      }),
      runs: 1,
      length: 1,
    });
    expect(report.failures[0]).toMatchObject({ invariant: "nothing is left", phase: "uninstall" });
  });

  it("finds rows of the removed workspace in a table keyed by another column", async () => {
    const keeper = defineAddon({
      ...base,
      migrations: [
        { version: 1, statements: ["CREATE TABLE ledger (ws TEXT NOT NULL, note TEXT NOT NULL)"] },
      ],
      actions: (action) => ({
        note: action({
          async handler(ctx) {
            await ctx.db!.run(sql("INSERT INTO ledger VALUES (?, ?)", [ctx.workspaceId, "kept"]));
            return json({ ok: true });
          },
        }),
      }),
    });
    const report = await checkInvariants({
      ...bareWorld,
      addon: keeper,
      invariants: [],
      steps: [
        {
          name: "a note is kept",
          async run(world) {
            expect((await world.action("/actions/note")).status).toBe(200);
          },
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.failures[0]).toMatchObject({
      invariant: INVARIANT_UNINSTALL_DATA,
      phase: "uninstall",
      message: "Rows of the removed workspace remain in ledger (1).",
    });
  });
});

const busy = { key: "busy-reader", name: "Busy reader", baseUrl: "https://busy.example" };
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
      check(world) {
        const ended = statuses(world);
        world.compared(ended.length, "a scheduled run");
        return (
          ended.every((status) => status === "succeeded") || `The runs ended ${ended.join(", ")}.`
        );
      },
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

describe("checkInvariants and the add-on's clock", { timeout: 60_000 }, () => {
  const MINUTE = 60_000;
  /** The add-on's clock also ticks while a run executes, so it is at most this far ahead of Clockify's. */
  const SLACK = MINUTE;
  const timed = defineAddon({
    ...busy,
    store: "sqlite",
    actions: (action) => ({
      now: action({ handler: (ctx) => json({ now: ctx.now() }) }),
    }),
    jobs: {
      stamp: job({
        every: "hour",
        concurrency: "one-per-job",
        async run(ctx) {
          await ctx.storage.put("clock", "job", { now: ctx.now() });
          return "stamped";
        },
      }),
    },
  });

  it("gives every handler Clockify's clock: the seed's start, the hour a scheduled run takes and the time that passes", async () => {
    const report = await checkInvariants({
      ...bareWorld,
      addon: timed,
      invariants: [],
      steps: [
        {
          name: "a page reads the clock, the hourly job runs, time passes and the process restarts later",
          async run(world) {
            /** How far a handler's clock is ahead of Clockify's. */
            const ahead = async () => {
              const response = await world.action("/actions/now");
              return ((await response.json()) as { now: number }).now - world.clock.now();
            };
            expect(await ahead()).toBeGreaterThanOrEqual(0);
            expect(await ahead()).toBeLessThan(SLACK);
            // A rule reads the same clock from the world.
            const read = world.now();
            const response = await world.action("/actions/now");
            const handled = ((await response.json()) as { now: number }).now;
            expect(handled).toBeGreaterThanOrEqual(read);
            expect(handled).toBeLessThanOrEqual(world.now());

            // A scheduled run is an hour later for Clockify and for the job alike.
            const before = world.clock.now();
            expect(await world.runSchedules()).toEqual([{ job: "stamp", status: "succeeded" }]);
            expect(world.clock.now() - before).toBe(60 * MINUTE);
            const [row] = await world.db.run(
              sql(
                "SELECT value_json FROM clockify_addon_data WHERE workspace_id = ? AND collection = 'clock'",
                [world.workspaceId],
              ),
            );
            const stamped = (JSON.parse(String(row!.value_json)) as { now: number }).now;
            expect(stamped - world.clock.now()).toBeGreaterThanOrEqual(0);
            expect(stamped - world.clock.now()).toBeLessThan(SLACK);

            await world.advance(90 * MINUTE);
            expect(await ahead()).toBeLessThan(SLACK);

            // Only a restart's own shift moves the add-on's clock away from Clockify's.
            await world.restart({ laterMs: 5 * MINUTE });
            expect(await ahead()).toBeGreaterThanOrEqual(5 * MINUTE);
            expect(await ahead()).toBeLessThan(5 * MINUTE + SLACK);
          },
        },
      ],
      runs: 3,
      length: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  it("keeps a clock the caller gives in env.now", async () => {
    const fixed = Date.parse("2031-05-06T07:08:09Z");
    const report = await checkInvariants({
      ...bareWorld,
      addon: timed,
      env: { now: () => fixed },
      invariants: [
        {
          name: "a handler reads the given clock",
          async check(world) {
            const { now } = (await (await world.action("/actions/now")).json()) as { now: number };
            world.compared(1, "an answer of the add-on");
            return now === fixed ? undefined : `The handler read ${now}.`;
          },
        },
      ],
      steps: [{ name: "nothing happens", run() {} }],
      runs: 1,
      length: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });
});

describe("checkInvariants and the Clockify twin", { timeout: 60_000 }, () => {
  it("lets virtual time pass between steps, so the twin's per-second rate limit applies per step", async () => {
    const addon = defineAddon({
      ...busy,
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
    const report = await checkInvariants({
      ...bareWorld,
      addon,
      ...schedules,
    });
    expect(report.failures).toEqual([]);
  });

  /** A job that saves an entry without a description: a write no recording covers. */
  const untitled = defineAddon({
    ...busy,
    store: "sqlite",
    jobs: {
      log: job({
        every: "hour",
        concurrency: "one-per-job",
        uses: ["timeEntries.create"],
        async run(ctx) {
          await ctx.clockify.timeEntries.create({
            body: { start: "2026-12-14T08:00:00Z", end: "2026-12-14T09:00:00Z" },
          });
          return "saved";
        },
      }),
    },
  });

  it("answers a write no recording covers from the behaviour model by default", async () => {
    const saved: number[] = [];
    const report = await checkInvariants({
      ...bareWorld,
      addon: untitled,
      ...schedules,
      invariants: [
        ...schedules.invariants,
        {
          name: "Clockify has the entry",
          check(world) {
            const entries = (
              world.clock.state.entries as { timeInterval?: { start?: string } }[]
            ).filter(({ timeInterval }) => timeInterval?.start === "2026-12-14T08:00:00Z");
            saved.push(entries.length);
            world.compared(entries.length, "an entry");
            return entries.length === statuses(world).length ? undefined : "The entry is missing.";
          },
        },
      ],
      length: 1,
    });
    expect(report.failures).toEqual([]);
    expect(saved.at(-1)).toBe(1);
  });

  /** A person lists tags and throws on any error, and the add-on lists them too. Every step is preceded by a 429. */
  function rateLimited(fault: Record<string, unknown>) {
    const addonStatuses: number[] = [];
    const suite = defineInvariants({
      invariants: [],
      steps: [
        {
          name: "a person lists the tags",
          async run(world) {
            const response = await world.userFetch()(
              `${world.clock.url}/workspaces/${world.workspaceId}/tags`,
              { headers: { "x-api-key": "local" } },
            );
            if (!response.ok) throw new Error(`GET /tags returned ${response.status}.`);
          },
        },
        {
          name: "the add-on lists the tags",
          async run(world) {
            await world.action("/actions/tags");
          },
        },
      ],
      async transport(request, next) {
        const response = await next(request);
        addonStatuses.push(response.status);
        return response;
      },
      faults: [{ kind: "clockify-429", ...fault }],
      faultRate: 1,
      runs: 3,
      length: 6,
    });
    return { suite, addonStatuses };
  }

  it("aims a twin fault at the add-on's own requests unless the fault names a caller", async () => {
    const aimed = rateLimited({});
    const report = await checkInvariants({
      ...bareWorld,
      addon,
      ...aimed.suite,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(aimed.addonStatuses).toContain(429);

    const anyone = rateLimited({ caller: "any" });
    const failed = await checkInvariants({
      ...bareWorld,
      addon,
      ...anyone.suite,
    });
    expect(failed.ok).toBe(false);
    expect(formatInvariantReport(failed)).toContain("GET /tags returned 429.");

    const people = rateLimited({ caller: "user" });
    expect(
      (
        await checkInvariants({
          ...bareWorld,
          addon,
          ...people.suite,
        })
      ).ok,
    ).toBe(false);
    expect(people.addonStatuses).not.toContain(429);
  });

  it("keeps a fault that no step has met away from what a rule opens, for the next step", async () => {
    const answers: string[] = [];
    let asking = "step";
    const report = await checkInvariants({
      ...bareWorld,
      addon,
      invariants: [
        {
          name: "the tags open",
          async check(world) {
            asking = "rule";
            const { status } = await world.action("/actions/tags");
            asking = "step";
            world.compared(1, "a list of tags");
            return status === 200 || `The action answered ${status}.`;
          },
        },
      ],
      steps: [
        {
          name: "the first step queues a fault and the second one meets it",
          async run(world) {
            if (answers.length === 1) world.clock.inject({ kind: "server-error", remaining: 1 });
            else await world.action("/actions/tags");
          },
        },
      ],
      async transport(request, next) {
        const response = await next(request);
        answers.push(`${asking} ${response.status}`);
        return response;
      },
      runs: 1,
      length: 2,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    // The rule runs after the installation and after each step.
    expect(answers.slice(0, 3)).toEqual(["rule 200", "rule 200", "step 500"]);
    expect(answers).not.toContain("rule 500");
  });

  it('names the operation the twin has no recording for in the failure trace with decisions: "recorded"', async () => {
    const report = await checkInvariants({
      ...bareWorld,
      addon: untitled,
      ...schedules,
      emulator: { decisions: "recorded" },
      length: 1,
    });
    expect(report.ok).toBe(false);
    const { trace } = report.failures[0]!;
    const operation =
      "twin has no recording for timeEntries.create (POST /workspaces/000000000000000000000001/time-entries): ";
    // The operation, and the emulator's own reason.
    expect(trace.find((line) => line.startsWith(operation))).toMatch(/: \S.*\.$/);
    // The error that the add-on reports says it too, because the kit's client drops the body of an answer.
    expect(trace.find((line) => line.startsWith("reported: job:"))).toMatch(
      /HTTP 501\): POST \S+\. The emulator cannot answer timeEntries\.create/,
    );
  });

  it("says why a handler failed, with a text that a log would hide", async () => {
    const broken = defineAddon({
      ...base,
      actions: (action) => ({
        show: action({
          handler() {
            throw new Error("Give each row a unique key.");
          },
        }),
      }),
    });
    const report = await checkInvariants({
      addon: broken,
      steps: [
        {
          name: "the owner opens the table",
          async run(world) {
            const { status } = await world.action("/actions/show");
            if (status !== 200) throw new Error(`The action answered ${status}.`);
          },
        },
      ],
      invariants: [],
      runs: 1,
      length: 1,
    });
    expect(report.failures[0]!.trace).toContain("reported: router: Give each row a unique key.");
  });

  it("lists each operation the twin refused, although every rule holds, and warns once for each", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Every recorded update sends whole seconds.
    const body = { start: "2026-01-05T08:00:00.5Z", end: "2026-01-05T09:00:00.5Z" };
    try {
      // The add-on swallows the refusal, so no rule notices that the twin never answered.
      const careless = defineAddon({
        ...base,
        actions: (action) => ({
          peek: action({
            uses: ["timeEntries.update"],
            async handler(ctx) {
              await ctx.clockify.timeEntries
                .update({ timeEntryId: ENTRY, body })
                .catch(() => undefined);
              return json({ ok: true });
            },
          }),
        }),
      });
      const suite = defineInvariants({
        invariants: [
          {
            name: "the page answers",
            async check(world) {
              world.compared(1, "an answer of the add-on");
              return (await world.action("/actions/peek")).ok;
            },
          },
        ],
        steps: [{ name: "a minute passes", run: (world) => world.advance(60_000) }],
        emulator: { decisions: "recorded" },
        runs: 2,
        length: 1,
      });
      const report = await checkInvariants({
        ...bareWorld,
        addon: careless,
        ...suite,
        untriedWrites: { "actions.peek timeEntries.update": "The twin refuses its milliseconds" },
      });
      expect(report.ok, formatInvariantReport(report)).toBe(true);
      expect(report.refusals).toEqual([
        {
          operation: "timeEntries.update",
          method: "PUT",
          path: expect.stringMatching(/\/workspaces\/\{id\}\/time-entries\/\{id\}$/),
          reason: expect.stringMatching(/./),
        },
      ]);
      const lines = warn.mock.calls.map(([line]) => String(line));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(
        /^warning E_TWIN_REFUSAL timeEntries\.update \(PUT .*\): the offline result cannot be trusted for this operation/,
      );
      expect(formatInvariantReport(report)).toContain(lines[0]);

      // A transport that calls the twin past `next` and answers in its place hides nothing.
      warn.mockClear();
      const covered = await checkInvariants({
        addon: careless,
        ...suite,
        async transport(request, _next, world) {
          const answer = await world.clock.fetch(request);
          return answer.status === 501 ? Response.json({ id: ENTRY }) : answer;
        },
      });
      expect(covered.ok, formatInvariantReport(covered)).toBe(true);
      expect(covered.refusals).toEqual(report.refusals);
      expect(warn).toHaveBeenCalledTimes(1);

      // A request that a step sends as a person is not the add-on's. It fails the run: the step changed nothing.
      warn.mockClear();
      const person = await checkInvariants({
        ...bareWorld,
        addon,
        invariants: [],
        steps: [
          {
            name: "the owner sends an update the twin does not know",
            async run(world) {
              await world.userFetch()(
                `${world.clock.url}/workspaces/${world.workspaceId}/time-entries/${ENTRY}`,
                {
                  method: "PUT",
                  headers: { "x-api-key": "local", "content-type": "application/json" },
                  body: JSON.stringify(body),
                },
              );
            },
          },
        ],
        emulator: { decisions: "recorded" },
        runs: 1,
        length: 1,
      });
      expect(person.failures).toMatchObject([
        {
          invariant: "the run completes",
          phase: "step",
          message: expect.stringMatching(
            /^PUT \S+\/time-entries\/\w+ got no answer\. The emulator cannot answer timeEntries\.update/,
          ),
        },
      ]);
      expect(person.refusals).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  /**
   * An add-on that records each new entry after reading it from Clockify. With `swallow`, a refused read is dropped
   * with a 2xx answer, so Clockify never redelivers it.
   */
  const recorder = (swallow: boolean) =>
    defineAddon({
      key: "entry-recorder",
      name: "Entry recorder",
      baseUrl: "https://recorder.example",
      store: "sqlite",
      webhooks: {
        entries: webhook({
          events: "NEW_TIME_ENTRY",
          uses: ["timeEntries.get"],
          async handler(ctx) {
            let entry;
            try {
              entry = await ctx.clockify.timeEntries.get({
                timeEntryId: (ctx.payload as { id: string }).id,
              });
            } catch (error) {
              if (swallow) return;
              throw error;
            }
            await ctx.storage.put("entries", entry.id!, true);
          },
        }),
      },
    });
  const created = new WeakMap<object, string[]>();
  const recorded = (immediate: boolean) =>
    defineInvariants({
      invariants: [
        {
          name: "the add-on records every new entry",
          immediate,
          async check(world) {
            const rows = await world.db.run(
              sql(
                "SELECT item_key FROM clockify_addon_data WHERE workspace_id = ? AND collection = 'entries'",
                [world.workspaceId],
              ),
            );
            const keys = new Set(rows.map((row) => String(row.item_key)));
            const saved = created.get(world.clock) ?? [];
            world.compared(saved.length, "an entry that a user saved");
            const missing = saved.filter((id) => !keys.has(id));
            return missing.length ? `Entries ${missing.join(", ")} are not recorded.` : undefined;
          },
        },
      ],
      steps: [
        {
          name: "a user saves an entry",
          async run(world) {
            const response = await world.userFetch()(
              `${world.clock.url}/workspaces/${world.workspaceId}/time-entries`,
              {
                method: "POST",
                headers: { "x-api-key": "local", "content-type": "application/json" },
                body: JSON.stringify({
                  start: "2026-01-05T08:00:00Z",
                  end: "2026-01-05T09:00:00Z",
                  description: "Support",
                }),
              },
            );
            if (!response.ok) throw new Error(`POST /time-entries returned ${response.status}.`);
            const { id } = (await response.json()) as { id: string };
            created.set(world.clock, [...(created.get(world.clock) ?? []), id]);
          },
        },
      ],
      faults: [{ kind: "clockify-429", operation: "timeEntries.get" }],
      faultRate: 1,
      runs: 2,
      length: 3,
    });

  it("checks rules after Clockify redelivers a refused webhook, and catches a handler that drops it", async () => {
    const report = await checkInvariants({
      ...bareWorld,
      addon: recorder(false),
      ...recorded(false),
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);

    const dropped = await checkInvariants({
      ...bareWorld,
      addon: recorder(true),
      ...recorded(false),
    });
    expect(dropped.ok).toBe(false);
    expect(dropped.failures[0]).toMatchObject({
      invariant: "the add-on records every new entry",
      phase: "step",
    });

    // A rule that opts in to `immediate` sees the state before the redelivery.
    const early = await checkInvariants({
      ...bareWorld,
      addon: recorder(false),
      ...recorded(true),
    });
    expect(early.ok).toBe(false);
    expect(early.failures[0]?.trace).not.toContain(
      "Clockify redelivered NEW_TIME_ENTRY (attempt 2, succeeded)",
    );
  });

  it("repeats a delivery with an idempotency key of its own, as Clockify does", async () => {
    const keys: unknown[] = [];
    const suite = recorded(false);
    const report = await checkInvariants({
      ...bareWorld,
      addon: defineAddon({
        key: "key-recorder",
        name: "Key recorder",
        baseUrl: "https://recorder.example",
        store: "sqlite",
        webhooks: {
          entries: webhook({
            events: "NEW_TIME_ENTRY",
            async handler(ctx) {
              keys.push(ctx.request.headers["idempotency-key"]);
              await ctx.storage.put("entries", (ctx.payload as { id: string }).id, true);
            },
          }),
        },
      }),
      ...suite,
      faults: [],
      steps: suite.steps.map((step) => ({
        ...step,
        run(world: InvariantWorld) {
          world.repeatWebhooks();
          return step.run(world);
        },
      })),
      runs: 1,
      length: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(keys.length).toBeGreaterThan(1);
    expect(keys).not.toContain(undefined);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("ends a queued rate limit before the redelivery, but reports a delivery Clockify gave up on", async () => {
    const limited = await checkInvariants({
      ...bareWorld,
      addon: recorder(false),
      ...recorded(false),
      faults: [{ kind: "clockify-429", operation: "timeEntries.get", remaining: 2 }],
      runs: 1,
      length: 1,
    });
    expect(limited.ok, formatInvariantReport(limited)).toBe(true);

    const report = await checkInvariants({
      ...bareWorld,
      addon: recorder(false),
      ...recorded(false),
      // A sustained outage outlasts the redeliveries, unlike a rate limit. Clockify documents four of them.
      emulator: { webhookRetryMs: DOCUMENTED_RETRY_MS },
      faults: [{ kind: "server-error", operation: "timeEntries.get", remaining: 5 }],
      runs: 1,
      length: 1,
    });
    expect(report.ok).toBe(false);
    expect(report.failures[0]?.trace).toContain(
      "Clockify gave up on NEW_TIME_ENTRY after 5 attempts",
    );
  });

  it("lets three days pass until the last redelivery brings what an outage of an hour refused", async () => {
    const waits: number[] = [];
    const report = await checkInvariants({
      ...bareWorld,
      addon: recorder(false),
      ...recorded(false),
      emulator: { webhookRetryMs: DOCUMENTED_RETRY_MS },
      faults: [{ kind: "server-error", operation: "timeEntries.get", remaining: 4 }],
      settled: [
        {
          name: "the time of the last redelivery is over",
          check(world) {
            const events = world.clock.events ?? [];
            world.compared(events.length, "a delivery");
            for (const attempts of events.map(
              (event) => event.attempts as readonly { at: number }[],
            ))
              waits.push(...attempts.slice(1).map(({ at }, index) => at - attempts[index]!.at));
          },
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(waits).toEqual(DOCUMENTED_RETRY_MS);
  });

  it("says in the trace why the emulator sent no event", async () => {
    const heard = defineAddon({
      ...base,
      store: "sqlite",
      webhooks: {
        tasks: webhook({
          events: "TASK_UPDATED",
          async handler(ctx) {
            await ctx.storage.put("tasks", "changed", true);
          },
        }),
      },
    });
    const report = await checkInvariants({
      ...bareWorld,
      addon: heard,
      emulator: {
        plan: "ENTERPRISE",
        seed: {
          projects: [{ id: PROJECT, name: "Website" }],
          tasks: [{ id: TASK, name: "Design", projectId: PROJECT }],
        },
      },
      invariants: [],
      settled: [
        {
          name: "the add-on hears of a new rate",
          async check(world) {
            world.compared(1, "a task");
            const rows = await world.db.run(
              sql("SELECT item_key FROM clockify_addon_data WHERE collection = 'tasks'", []),
            );
            return rows.length > 0;
          },
        },
      ],
      steps: [
        {
          name: "the owner sets the rate of a task",
          async run(world) {
            const { status } = await world.userFetch()(
              `${world.clock.url}/workspaces/${world.workspaceId}/projects/${PROJECT}/tasks/${TASK}/hourly-rate`,
              {
                method: "PUT",
                headers: { "x-api-key": "local", "content-type": "application/json" },
                body: JSON.stringify({ amount: 5_000 }),
              },
            );
            if (status !== 200) throw new Error(`The rate got ${status}.`);
          },
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.failures[0]?.message).toBe("the add-on hears of a new rate does not hold.");
    expect(report.failures[0]!.trace).toContainEqual(
      expect.stringMatching(
        /^twin has no recording for the events after tasks\.\w+: No recording shows which events this change raises\./,
      ),
    );
  });
});

describe("checkInvariants and a run that a webhook started", { timeout: 60_000 }, () => {
  it("lets the run end before virtual time passes to the redelivery", async () => {
    const ended: string[] = [];
    const attempts = new Set<string>();
    const report = await checkInvariants({
      addon: defineAddon({
        key: "run-and-refuse",
        name: "Run and refuse",
        baseUrl: "https://run.example",
        store: "sqlite",
        webhooks: {
          tags: webhook({
            events: "NEW_TAG",
            async handler(ctx) {
              const { id } = ctx.payload as { id: string };
              if (attempts.has(id)) return;
              attempts.add(id);
              await ctx.jobs.start("slow", { subjectId: id });
              // Clockify sends the delivery again after a minute, longer than the lease of the run.
              throw new Error("Later.");
            },
          }),
        },
        jobs: {
          slow: job({
            async run(ctx) {
              await new Promise((resolve) => setTimeout(resolve, 100));
              ended.push(
                await ctx.fence().then(
                  () => "owned",
                  (error: Error) => error.message,
                ),
              );
            },
          }),
        },
      }),
      invariants: [],
      steps: [
        {
          name: "a user saves a tag",
          async run(world) {
            const response = await world.userFetch()(
              `${world.clock.url}/workspaces/${world.workspaceId}/tags`,
              {
                method: "POST",
                headers: { "x-api-key": "local", "content-type": "application/json" },
                body: JSON.stringify({ name: `Tag ${crypto.randomUUID()}` }),
              },
            );
            if (!response.ok) throw new Error(`POST /tags returned ${response.status}.`);
          },
        },
      ],
      runs: 1,
      length: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(ended).toEqual(["owned"]);
  });
});

describe("checkInvariants and the installing user's time zone", { timeout: 120_000 }, () => {
  const ZONES = [
    "UTC",
    "America/New_York",
    "America/Los_Angeles",
    "Europe/Belgrade",
    "Asia/Kolkata",
    "Pacific/Chatham",
  ];
  const MINUTE = 60_000;
  const DAY = 1440 * MINUTE;
  type Entry = { userId: string; timeInterval: { start: string; end: string | null } };

  /** The zone of the installing user and the time of the twin's clock, read from the twin. */
  function settingOf(world: InvariantWorld) {
    const installer = (
      world.clock.state.users as { id: string; settings: { timeZone: string } }[]
    ).find((user) => user.id === world.clock.userId)!;
    // The world names the zone the twin holds.
    expect(world.setting.timeZone).toBe(installer.settings.timeZone);
    return { timeZone: installer.settings.timeZone, now: world.clock.now() };
  }

  /** What each run of an idle suite starts with. */
  async function settings(options: Partial<CheckInvariantsOptions> = {}) {
    const seen: (ReturnType<typeof settingOf> & { seed: number })[] = [];
    const report = await checkInvariants({
      ...bareWorld,
      addon,
      invariants: [],
      steps: [{ name: "nothing happens", run() {} }],
      setup: (world) => void seen.push({ seed: world.seed, ...settingOf(world) }),
      length: 1,
      ...options,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    return seen;
  }

  /** The minutes a zone's wall clock is ahead of UTC at an instant. */
  function offsetMinutes(timeZone: string, instant: number): number {
    const part = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
      })
        .formatToParts(instant)
        .map(({ type, value }) => [type, Number(value)]),
    );
    const wall = Date.UTC(part.year!, part.month! - 1, part.day, part.hour, part.minute);
    return (wall - Math.floor(instant / MINUTE) * MINUTE) / MINUTE;
  }

  it("chooses the zone and the start of Clockify's clock from the seed, near a week boundary or a clock change", async () => {
    const first = await settings();
    expect(await settings()).toEqual(first);
    expect(first.map(({ seed }) => seed)).toEqual(Array.from({ length: 20 }, (_, run) => run + 1));
    expect(new Set(first.map(({ timeZone }) => timeZone))).toEqual(new Set(ZONES));

    const near = 180 * MINUTE;
    const nearMonday = first.filter(({ now }) => {
      // 1970-01-05 was a Monday.
      const sinceMonday = (((now - 4 * DAY) % (7 * DAY)) + 7 * DAY) % (7 * DAY);
      return Math.min(sinceMonday, 7 * DAY - sinceMonday) <= near;
    });
    const nearChange = first.filter(
      ({ timeZone, now }) =>
        offsetMinutes(timeZone, now - near - MINUTE) !== offsetMinutes(timeZone, now + near),
    );
    expect(nearMonday.length).toBeGreaterThan(0);
    expect(nearChange.length).toBeGreaterThan(0);
    expect(nearChange.every(({ timeZone }) => !["UTC", "Asia/Kolkata"].includes(timeZone))).toBe(
      true,
    );
    expect(new Set([...nearMonday, ...nearChange]).size).toBe(first.length);
    // Whole minutes, so an entry a step logs "now" has a time Clockify stores as sent.
    expect(first.every(({ now }) => now % MINUTE === 0)).toBe(true);

    // The emulator options may be made from what the seed chose, such as records dated around the start.
    const drawn: unknown[] = [];
    const told = await settings({
      emulator: (_seed, setting) => {
        drawn.push(setting);
        return {};
      },
      runs: 6,
    });
    expect(drawn).toMatchObject(
      told.map(({ timeZone, now }) => ({ timeZone, now: new Date(now).toISOString() })),
    );

    // A caller pins either one through the emulator's own options.
    const pinned = await settings({
      emulator: { timeZone: "Europe/Belgrade", now: "2026-07-01T10:00:00Z" },
      runs: 3,
    });
    expect(pinned.map(({ timeZone, now }) => [timeZone, new Date(now).toISOString()])).toEqual(
      Array.from({ length: 3 }, () => ["Europe/Belgrade", "2026-07-01T10:00:00.000Z"]),
    );
  });

  /**
   * An add-on that sums a user's finished hours on a UTC day. With `raw` it sends the day's two instants to the
   * time-entry list as they are; without, it reads through timeEntriesIn.
   */
  const dayHours = (raw: boolean) =>
    defineAddon({
      ...base,
      actions: (action) => ({
        hours: action({
          uses: ["timeEntries.listForUser"],
          async handler(ctx) {
            const { userId, day } = ctx.body as { userId: string; day: string };
            const window = dayWindow(day);
            let hours = 0;
            if (raw)
              for (const entry of await ctx.clockify.timeEntries.listForUser({ userId, ...window }))
                hours += entryHours(entry);
            else
              for await (const entry of timeEntriesIn(ctx.clockify, window, {
                userId,
                types: "all",
              }))
                hours += entryHours(entry);
            return json({ hours });
          },
        }),
      }),
    });

  /** The owner logs half hours around the twin's time; the add-on's sum for each UTC day nearby is checked. */
  const logged = defineInvariants({
    invariants: [
      {
        name: "a day's hours are the hours of the entries that start in that UTC day",
        async check(world) {
          const userId = world.clock.userId;
          const today = Math.floor(world.clock.now() / DAY) * DAY;
          for (const from of [today - DAY, today, today + DAY]) {
            const day = new Date(from).toISOString().slice(0, 10);
            let expected = 0;
            for (const entry of world.clock.state.entries as Entry[]) {
              const start = Date.parse(entry.timeInterval.start);
              if (entry.userId !== userId || !entry.timeInterval.end) continue;
              if (start >= from && start < from + DAY)
                expected += (Date.parse(entry.timeInterval.end) - start) / (60 * MINUTE);
            }
            const response = await world.action("/actions/hours", { userId, day });
            if (!response.ok) return `The hours of ${day} answered ${response.status}.`;
            const { hours } = (await response.json()) as { hours: number };
            world.compared(1, "a day");
            if (hours !== expected)
              return `The add-on counts ${hours} h on ${day}, but the entries that start then have ${expected} h.`;
          }
          return undefined;
        },
      },
    ],
    steps: [
      {
        name: "the owner logs half an hour within four hours of now",
        async run(world) {
          const start = world.clock.now() + (world.random.int(480) - 240) * MINUTE;
          const response = await world.userFetch()(
            `${world.clock.url}/workspaces/${world.workspaceId}/time-entries`,
            {
              method: "POST",
              headers: { "x-api-key": "local", "content-type": "application/json" },
              body: JSON.stringify({
                start: new Date(start).toISOString(),
                end: new Date(start + 30 * MINUTE).toISOString(),
                description: "Support",
              }),
            },
          );
          if (!response.ok) throw new Error(`POST /time-entries returned ${response.status}.`);
          world.note(`  logged from ${new Date(start).toISOString()}`);
        },
      },
    ],
    length: 6,
  });

  it("fails an add-on that sends a UTC day's bounds to the time-entry list, and names the zone and the start", async () => {
    const report = await checkInvariants({
      ...bareWorld,
      addon: dayHours(true),
      ...logged,
    });
    expect(report.ok).toBe(false);
    const [failure] = report.failures;
    expect(failure).toMatchObject({
      invariant: "a day's hours are the hours of the entries that start in that UTC day",
      phase: "step",
    });
    expect(ZONES.slice(1)).toContain(failure!.setting.timeZone);
    expect(Number.isFinite(Date.parse(failure!.setting.now))).toBe(true);
    const text = formatInvariantReport(report);
    expect(text).toContain(`Replay with seed ${failure!.seed} and runs 1.`);
    expect(text).toContain(`in the time zone ${failure!.setting.timeZone}`);
    expect(text).toContain(`Clockify's clock starts at ${failure!.setting.now}`);

    // The seed alone replays the run, zone and start included.
    const replayed = await checkInvariants({
      ...bareWorld,
      addon: dayHours(true),
      ...logged,
      seed: failure!.seed,
      runs: 1,
    });
    expect(replayed.failures).toEqual(report.failures);
    // The same steps with the installing user in UTC hide the mistake.
    const inUtc = await checkInvariants({
      ...bareWorld,
      addon: dayHours(true),
      ...logged,
      seed: failure!.seed,
      runs: 1,
      emulator: { timeZone: "UTC" },
    });
    expect(inUtc.ok, formatInvariantReport(inUtc)).toBe(true);
  });

  it("passes the same add-on once it reads through timeEntriesIn", async () => {
    const report = await checkInvariants({
      ...bareWorld,
      addon: dayHours(false),
      ...logged,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });
});

describe("checkInvariants and the rest of the world", { timeout: 120_000 }, () => {
  const DAY = 86_400_000;
  type Setting = InvariantWorld["setting"];
  type Dimension =
    "role" | "plan" | "currency" | "weekStart" | "workspaceWeekStart" | "processTimeZone";
  const DAYS = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
  /** The name Intl gives a zone, so an alias such as Asia/Calcutta compares equal. */
  const zoneName = (timeZone?: string) =>
    new Intl.DateTimeFormat("en-GB", { timeZone }).resolvedOptions().timeZone;

  /** What the twin and the process hold in a run, read from them and not from the harness. */
  function held(world: InvariantWorld) {
    const clock = world.clock as unknown as {
      environment(): {
        role: string;
        plan: string;
        currencies: { code: string; isDefault: boolean }[];
      };
      state: { memberProfiles: { id: string; weekStart: string }[] };
    };
    const { role, plan, currencies } = clock.environment();
    const profile = clock.state.memberProfiles.find(({ id }) => id === world.clock.userId)!;
    return {
      role,
      plan,
      currency: currencies.find((currency) => currency.isDefault)!.code,
      weekStart: profile.weekStart,
      workspaceWeekStart: (world.clock.settings as { weekStart: string }).weekStart,
      processTimeZone: zoneName(),
    };
  }

  /** What each run of an idle suite starts with. */
  async function worlds(target = addon, options: Partial<CheckInvariantsOptions> = {}) {
    const seen: ReturnType<typeof held>[] = [];
    const report = await checkInvariants({
      ...bareWorld,
      addon: target,
      invariants: [],
      steps: [{ name: "nothing happens", run() {} }],
      setup(world) {
        const twin = held(world);
        // The world names what the twin and the process hold.
        expect({
          ...world.setting,
          processTimeZone: zoneName(world.setting.processTimeZone),
        }).toMatchObject(twin);
        seen.push(twin);
      },
      length: 1,
      ...options,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    return seen;
  }
  const values = (seen: readonly ReturnType<typeof held>[], dimension: Dimension) =>
    new Set(seen.map((world) => world[dimension]));

  it("chooses the installer's role, the plan, the currency, the week start and the process's time zone from the seed", async () => {
    const before = [process.env.TZ, zoneName()];
    const first = await worlds();
    expect(await worlds()).toEqual(first);
    expect(first).toHaveLength(20);
    expect(values(first, "role")).toEqual(new Set(["owner", "admin"]));
    expect(values(first, "plan")).toEqual(
      new Set(["FREE", "TRIAL", "BASIC", "STANDARD", "PRO", "ENTERPRISE"]),
    );
    expect(values(first, "currency")).toEqual(new Set(["USD", "EUR", "JPY"]));
    expect(values(first, "weekStart")).toEqual(new Set(["MONDAY", "SUNDAY", "SATURDAY"]));
    expect(values(first, "workspaceWeekStart")).toEqual(new Set(["MONDAY", "SUNDAY", "SATURDAY"]));
    expect(first.some((world) => world.weekStart !== world.workspaceWeekStart)).toBe(true);
    expect(values(first, "processTimeZone")).toEqual(
      new Set(["UTC", "America/Los_Angeles", "Europe/Belgrade", "Asia/Kolkata"].map(zoneName)),
    );
    // The dimensions do not move in step: an admin and an owner each meet more than one plan and one zone.
    for (const role of ["owner", "admin"]) {
      const theirs = first.filter((world) => world.role === role);
      expect(values(theirs, "plan").size).toBeGreaterThan(1);
      expect(values(theirs, "processTimeZone").size).toBeGreaterThan(1);
    }
    // The process has its own zone again after the runs.
    expect([process.env.TZ, zoneName()]).toEqual(before);

    // Every value of a dimension comes within as many runs as it has values, wherever the seeds start.
    expect(values(await worlds(addon, { seed: 4711, runs: 11 }), "plan").size).toBe(6);
  });

  it.each(["database", "receiver of the outside calls"])(
    "gives the process its own time zone back when the %s does not open",
    async (part) => {
      const before = [process.env.TZ, zoneName()];
      const closed = vi.fn();
      const fails = () => {
        throw new Error("It does not open.");
      };
      const report = checkInvariants({
        ...bareWorld,
        addon,
        invariants: [],
        steps: [{ name: "nothing happens", run() {} }],
        setting: { processTimeZone: "Asia/Kolkata" },
        async database() {
          if (part === "database") fails();
          const db = createSqliteDatabase(":memory:");
          vi.spyOn(Server.prototype, "listen").mockImplementationOnce(fails);
          return { db, close: closed };
        },
      });
      await expect(report).rejects.toThrow("It does not open.");
      expect([process.env.TZ, zoneName()]).toEqual(before);
      expect(closed).toHaveBeenCalledTimes(part === "database" ? 0 : 1);
    },
  );

  it("chooses only plans at or above the plan the manifest names", async () => {
    const pro = defineAddon({ ...base, minimalSubscriptionPlan: "PRO" });
    expect(values(await worlds(pro), "plan")).toEqual(new Set(["PRO", "TRIAL", "ENTERPRISE"]));
    const enterprise = defineAddon({ ...base, minimalSubscriptionPlan: "ENTERPRISE" });
    expect(values(await worlds(enterprise, { runs: 4 }), "plan")).toEqual(new Set(["ENTERPRISE"]));
  });

  it("gives the week start to the member profile, while the list of people says MONDAY", async () => {
    const reader = defineAddon({
      ...base,
      actions: (action) => ({
        tell: action({
          uses: ["memberProfiles.get", "users.list"],
          async handler({ clockify, userId }) {
            const { weekStart } = await clockify.memberProfiles.get({ userId });
            const people = await clockify.users.list({ "include-roles": false });
            const listed = people.find(({ id }) => id === userId);
            return { profile: weekStart, listed: listed?.settings?.weekStart };
          },
        }),
      }),
    });
    const seen: unknown[] = [];
    const report = await checkInvariants({
      ...bareWorld,
      addon: reader,
      invariants: [],
      steps: [
        {
          name: "ask",
          async run(world) {
            seen.push(await (await world.action("/actions/tell")).json());
          },
        },
      ],
      setting: { weekStart: "SATURDAY" },
      runs: 1,
      length: 1,
    });
    expect(report.failures).toEqual([]);
    expect(seen).toContainEqual({ profile: "SATURDAY", listed: "MONDAY" });
  });

  it("holds a dimension at the value the suite gives", async () => {
    const setting = {
      role: "admin",
      plan: "STANDARD",
      currency: "JPY",
      weekStart: "SATURDAY",
      workspaceWeekStart: "SUNDAY",
      processTimeZone: "Asia/Kolkata",
    } as const;
    const seen = await worlds(addon, { setting, runs: 4 });
    expect(seen).toEqual(
      Array.from({ length: 4 }, () => ({ ...setting, processTimeZone: zoneName("Asia/Kolkata") })),
    );
  });

  /** The first day of the week that holds an instant, as a UTC date, for a week that starts on `weekStart`. */
  function weekOf(instant: number, weekStart: string) {
    const day = Math.floor(instant / DAY);
    // 1970-01-01 was a Thursday.
    const back = (((day + 4 - DAYS.indexOf(weekStart)) % 7) + 7) % 7;
    return new Date((day - back) * DAY).toISOString().slice(0, 10);
  }
  const price = (currency: string, digits?: number) =>
    new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency,
      currencyDisplay: "code",
      ...(digits !== undefined && { minimumFractionDigits: digits, maximumFractionDigits: digits }),
    }).format(1250);

  /**
   * An add-on whose page action tells the installer about the workspace. `planted` puts in one mistake, which shows
   * for one value of one dimension only.
   */
  const teller = (planted?: Dimension) =>
    defineAddon({
      ...base,
      actions: (action) => ({
        tell: action({
          uses: ["workspaces.get", "users.getCurrentUser"],
          async handler(ctx) {
            const role = ctx.claims.workspaceRole;
            // The mistake: only the owner counts as an administrator.
            if (role !== "OWNER" && (planted === "role" || role !== "ADMIN"))
              return json({ error: "Only an administrator can read this." }, 403);
            const workspace = (await ctx.clockify.workspaces.get()) as unknown as {
              featureSubscriptionType: string;
              currencies: { code: string; isDefault: boolean }[];
              workspaceSettings: { weekStart: string };
            };
            const user = (await ctx.clockify.users.getCurrentUser()) as {
              settings: { weekStart: string };
            };
            const plan = workspace.featureSubscriptionType;
            const currency = workspace.currencies.find((item) => item.isDefault)!.code;
            const { weekStart } = user.settings;
            const { weekStart: teamStart } = workspace.workspaceSettings;
            const now = new Date(ctx.now());
            return json({
              // The mistake: a trial, which has the paid features, counts as the free plan.
              paid: plan !== "FREE" && !(planted === "plan" && plan === "TRIAL"),
              // The mistake: two decimals for every currency, and the yen has none.
              price: price(currency, planted === "currency" ? 2 : undefined),
              // The mistake: a week can start on Monday or Saturday only.
              week: weekOf(
                ctx.now(),
                planted === "weekStart" && weekStart === "SUNDAY" ? "MONDAY" : weekStart,
              ),
              // The mistake: the workspace's week can start on Monday or Sunday only.
              teamWeek: weekOf(
                ctx.now(),
                planted === "workspaceWeekStart" && teamStart === "SATURDAY" ? "MONDAY" : teamStart,
              ),
              // The mistake: the process's wall clock, which is the UTC minute in a zone of whole hours.
              minute: planted === "processTimeZone" ? now.getMinutes() : now.getUTCMinutes(),
            });
          },
        }),
      }),
    });

  /** One rule for each dimension: what the add-on tells is what the twin holds. */
  const told = (world: InvariantWorld) =>
    world.action("/actions/tell").then(async (response) => ({
      status: response.status,
      ...((await response.json()) as {
        paid: boolean;
        price: string;
        week: string;
        teamWeek: string;
        minute: number;
      }),
    }));
  const rule = (
    name: string,
    check: (
      answer: Awaited<ReturnType<typeof told>>,
      twin: ReturnType<typeof held>,
      world: InvariantWorld,
    ) => unknown,
  ) => ({
    name,
    async check(world: InvariantWorld) {
      const before = world.now();
      const answer = await told(world);
      // The minute or the week changed while the add-on answered: the next check compares it.
      if (Math.floor(before / 60_000) !== Math.floor(world.now() / 60_000)) return undefined;
      world.compared(1, "an answer of the add-on");
      return check(answer, held(world), world);
    },
  });
  const RULES: Record<Dimension, ReturnType<typeof rule>> = {
    role: rule("the person who installed the add-on can read the page", (answer) =>
      answer.status === 200 ? undefined : `The installer got ${answer.status}.`,
    ),
    plan: rule("the page says paid when the plan has the paid features", (answer, twin) =>
      answer.status !== 200 || answer.paid === (twin.plan !== "FREE")
        ? undefined
        : `The page says paid=${answer.paid} on the ${twin.plan} plan.`,
    ),
    currency: rule("the page shows a price as the workspace currency writes it", (answer, twin) =>
      answer.status !== 200 || answer.price === price(twin.currency)
        ? undefined
        : `The page shows ${answer.price}, but 1250 in ${twin.currency} is ${price(twin.currency)}.`,
    ),
    weekStart: rule(
      "the page names the week by the installer's first day of the week",
      (answer, twin, world) =>
        answer.status !== 200 || answer.week === weekOf(world.now(), twin.weekStart)
          ? undefined
          : `The page names the week of ${answer.week}, but a week that starts on ${twin.weekStart} began on ${weekOf(world.now(), twin.weekStart)}.`,
    ),
    workspaceWeekStart: rule(
      "the page names the team's week by the workspace's first day of the week",
      (answer, twin, world) =>
        answer.status !== 200 || answer.teamWeek === weekOf(world.now(), twin.workspaceWeekStart)
          ? undefined
          : `The page names the week of ${answer.teamWeek}, but the workspace's week starts on ${twin.workspaceWeekStart}.`,
    ),
    processTimeZone: rule("the page shows the UTC minute", (answer, _twin, world) => {
      const minute = new Date(world.now()).getUTCMinutes();
      return answer.status !== 200 || answer.minute === minute
        ? undefined
        : `The page shows minute ${answer.minute}, but the UTC minute is ${minute}.`;
    }),
  };
  const suite = defineInvariants({
    invariants: Object.values(RULES),
    steps: [{ name: "an hour passes", run: (world) => world.advance(3_600_000) }],
    length: 2,
  });

  it("passes an add-on that reads each of them from Clockify", async () => {
    const report = await checkInvariants({
      ...bareWorld,
      addon: teller(),
      ...suite,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  /** What a report shows for each part of the world that a failure does not need. */
  const PLAINEST: Setting = {
    timeZone: "UTC",
    now: "2026-12-16T12:00:00.000Z",
    role: "owner",
    plan: "ENTERPRISE",
    currency: "USD",
    weekStart: "MONDAY",
    workspaceWeekStart: "MONDAY",
    processTimeZone: "UTC",
  };
  /** A suite whose one rule holds unless the world matches, whatever the steps did. */
  const failsIn = (matches: (setting: Setting) => boolean, message = () => "It matches.") =>
    defineInvariants({
      invariants: [
        {
          name: "the world does not match",
          check(world) {
            world.compared(1, "a world");
            return matches(world.setting) ? message() : undefined;
          },
        },
      ],
      steps: [{ name: "nothing happens", run() {} }],
      length: 1,
    });

  it("reports the simplest world that still fails, and each part of the world that the failure needs", async () => {
    // A mistake that needs two parts together.
    const both = await checkInvariants({
      ...bareWorld,
      addon,
      ...failsIn(({ role, plan }) => role === "admin" && ["FREE", "BASIC"].includes(plan)),
      runs: 60,
    });
    const [failure] = both.failures;
    expect(failure!.needs).toEqual(["role", "plan"]);
    expect(failure!.setting).toEqual({
      ...PLAINEST,
      role: "admin",
      plan: expect.stringMatching(/^(FREE|BASIC)$/),
    });
    expect(formatInvariantReport(both)).toContain(
      "The failure needs the installing user's role and the plan.",
    );

    // A mistake that shows in every world.
    const always = await checkInvariants({
      ...bareWorld,
      addon,
      ...failsIn(() => true),
    });
    expect(always.failures[0]).toMatchObject({ seed: 1, setting: PLAINEST, needs: [] });
    expect(formatInvariantReport(always)).toContain(
      "The failure needs no special part of the world.",
    );

    // A part that the suite holds stays, and is not a finding.
    const held = await checkInvariants({
      ...bareWorld,
      addon,
      ...failsIn(() => true),
      setting: { plan: "FREE" },
    });
    expect(held.failures[0]).toMatchObject({ setting: { ...PLAINEST, plan: "FREE" }, needs: [] });
  });

  it("does not take another error in a simpler world for the same failure", async () => {
    const report = await checkInvariants({
      ...bareWorld,
      addon,
      invariants: [],
      steps: [
        {
          name: "the page opens",
          run({ setting: { role, now } }) {
            if (role === "admin") throw new Error("The admin's page broke.");
            if (now === PLAINEST.now) throw new Error("The owner's page broke.");
          },
        },
      ],
      length: 1,
    });
    expect(report.failures[0]).toMatchObject({
      message: "The admin's page broke. (during step 0: the page opens)",
      setting: { ...PLAINEST, role: "admin" },
      needs: ["role"],
    });
  });

  it("takes the same error at another step of a simpler world for the same failure", async () => {
    let opened = 0;
    const report = await checkInvariants({
      ...bareWorld,
      addon,
      invariants: [],
      setup() {
        opened = 0;
      },
      steps: [
        {
          name: "the page opens",
          run({ setting: { now } }) {
            // In the plainest world only the second page breaks.
            if (now !== PLAINEST.now || ++opened > 1) throw new Error("The page broke.");
          },
        },
      ],
      length: 2,
    });
    expect(report.failures[0]).toMatchObject({
      message: "The page broke. (during step 1: the page opens)",
      setting: PLAINEST,
      needs: [],
    });
  });

  it("replays a failure after the upgrade run from its seed alone", async () => {
    const migrations = [
      { version: 1, statements: ["CREATE TABLE old (workspace_id TEXT NOT NULL)"] },
      { version: 2, statements: ["CREATE TABLE new (workspace_id TEXT NOT NULL)"] },
    ];
    const target = defineAddon({ ...base, store: "sqlite", migrations });
    const suite = {
      addon: target,
      ...failsIn(({ currency }) => currency === "JPY"),
      upgrade: { from: 1 },
    };
    const report = await checkInvariants(suite);
    const [failure] = report.failures;
    // A later seed than the first, which is the only one that gets the upgrade.
    expect(failure!.seed).toBeGreaterThan(1);
    const replayed = await checkInvariants({
      ...bareWorld,
      ...suite,
      seed: failure!.seed,
      runs: 1,
    });
    expect(replayed.failures).toEqual(report.failures);
  });

  /** The one value that shows each planted mistake, the words the report uses for it, and a value that hides it. */
  const PLANTED: Record<Dimension, { shows: string; words: string; hides: string }> = {
    role: { shows: "admin", words: "The installing user is an admin", hides: "owner" },
    plan: { shows: "TRIAL", words: "the workspace is on the TRIAL plan", hides: "PRO" },
    currency: { shows: "JPY", words: "its currency is JPY", hides: "EUR" },
    weekStart: { shows: "SUNDAY", words: "whose week starts on SUNDAY", hides: "SATURDAY" },
    workspaceWeekStart: {
      shows: "SATURDAY",
      words: "its week starts on SATURDAY",
      hides: "SUNDAY",
    },
    processTimeZone: {
      shows: "Asia/Kolkata",
      words: "the add-on's process is in the time zone Asia/Kolkata",
      hides: "America/Los_Angeles",
    },
  };
  for (const dimension of Object.keys(PLANTED) as Dimension[])
    it(`finds a mistake that shows for one ${dimension} only, names that world, and passes when the ${dimension} is held at another`, async () => {
      const { shows, words, hides } = PLANTED[dimension];
      const report = await checkInvariants({
        ...bareWorld,
        addon: teller(dimension),
        ...suite,
      });
      expect(report.ok).toBe(false);
      const [failure] = report.failures;
      expect(failure!.invariant).toBe(RULES[dimension].name);
      // The report gives the simplest world that still fails: only the part that shows the mistake is special.
      expect(failure!.setting).toEqual({ ...PLAINEST, [dimension]: shows });
      expect(failure!.needs).toEqual([dimension]);
      const text = formatInvariantReport(report);
      expect(text).toContain(`Replay with seed ${failure!.seed} and runs 1.`);
      expect(text).toContain("The simplest world that still fails:");
      expect(text).toContain(words);
      // The whole world is in the report, not only the dimension that failed.
      const setting: Setting = failure!.setting;
      for (const value of [setting.timeZone, setting.now, setting.plan, setting.currency])
        expect(text).toContain(value);

      // The seed alone replays the run, world included.
      const replayed = await checkInvariants({
        ...bareWorld,
        addon: teller(dimension),
        ...suite,
        seed: failure!.seed,
        runs: 1,
      });
      expect(replayed.failures).toEqual(report.failures);
      // With the dimension held at another value, no run shows the mistake.
      const held = await checkInvariants({
        ...bareWorld,
        addon: teller(dimension),
        ...suite,
        setting: { [dimension]: hides },
      });
      expect(held.ok, formatInvariantReport(held)).toBe(true);
    });
});
