import { describe, expect, it } from "vitest";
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
import {
  checkInvariants,
  defineInvariants,
  formatInvariantReport,
  INVARIANT_UNINSTALL_DATA,
  type CheckInvariantsOptions,
  type InvariantWorld,
} from "../src/testing";

const OTHER = "0000000000000000000000c7";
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
  it("acts as roster members, restarts on the same database, lets time pass and stands between the add-on and Clockify", async () => {
    const calls: string[] = [];
    const setups: number[] = [];
    const removed: number[] = [];
    const instances = new Set<unknown>();
    const suite = defineInvariants({
      emulator: (seed: number) => ({
        seed: {
          users: [
            { id: OTHER, name: `Member ${seed}`, email: "member@example.com", status: "ACTIVE" },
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
    const report = await checkInvariants({ addon, ...suite });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(setups).toEqual([1, 2]);
    expect(removed).toEqual([1, 2]);
    expect(calls.some((path) => path.endsWith("/tags"))).toBe(true);
    expect(instances.size).toBeGreaterThan(2);
  });

  it("reports a rule checked after removal by name", async () => {
    const report = await checkInvariants({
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
      addon: timed,
      env: { now: () => fixed },
      invariants: [
        {
          name: "a handler reads the given clock",
          async check(world) {
            const { now } = (await (await world.action("/actions/now")).json()) as { now: number };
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
    const report = await checkInvariants({ addon, ...schedules });
    expect(report.failures).toEqual([]);
  });

  /** A job that adds the workspace's first tag to an untagged entry: a write no recording covers. */
  /** Tags the entry. `stamp` rewrites the times it sends back. */
  const taggerWith = (stamp: (instant: string) => string) =>
    defineAddon({
      ...busy,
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
                start: stamp(entry.timeInterval.start!),
                end: stamp(entry.timeInterval.end!),
                tagIds: [tag!.id!],
              },
            });
            return "tagged";
          },
        }),
      },
    });
  const tagger = taggerWith((instant) => instant);

  it("answers a write no recording covers from the behaviour model by default", async () => {
    const tagged: string[][] = [];
    const report = await checkInvariants({
      addon: tagger,
      ...schedules,
      invariants: [
        ...schedules.invariants,
        {
          name: "the entry carries the tag",
          check(world) {
            const entry = (world.clock.state.entries as { id: string; tagIds?: string[] }[]).find(
              (item) => item.id === ENTRY,
            );
            tagged.push(entry?.tagIds ?? []);
            return statuses(world).length > 0 && !entry?.tagIds?.length
              ? "The entry has no tag."
              : undefined;
          },
        },
      ],
      length: 1,
    });
    expect(report.failures).toEqual([]);
    expect(tagged.at(-1)?.length).toBe(1);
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
    const report = await checkInvariants({ addon, ...aimed.suite });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(aimed.addonStatuses).toContain(429);

    const anyone = rateLimited({ caller: "any" });
    const failed = await checkInvariants({ addon, ...anyone.suite });
    expect(failed.ok).toBe(false);
    expect(formatInvariantReport(failed)).toContain("GET /tags returned 429.");

    const people = rateLimited({ caller: "user" });
    expect((await checkInvariants({ addon, ...people.suite })).ok).toBe(false);
    expect(people.addonStatuses).not.toContain(429);
  });

  it('names the operation the twin has no recording for in the failure trace with decisions: "recorded"', async () => {
    // Recorded decisions answer an entry update from the model only for whole-second times, as every recorded
    // update sends; a sub-second time stays outside every recording.
    const report = await checkInvariants({
      addon: taggerWith((instant) => instant.replace(/(\.\d+)?Z$/, ".5Z")),
      ...schedules,
      emulator: { decisions: "recorded" },
      length: 1,
    });
    expect(report.ok).toBe(false);
    expect(report.failures[0]?.trace).toContain(
      `twin has no recording for timeEntries.update (PUT /workspaces/000000000000000000000001/time-entries/${ENTRY})`,
    );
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
            const missing = (created.get(world.clock) ?? []).filter((id) => !keys.has(id));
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
    const report = await checkInvariants({ addon: recorder(false), ...recorded(false) });
    expect(report.ok, formatInvariantReport(report)).toBe(true);

    const dropped = await checkInvariants({ addon: recorder(true), ...recorded(false) });
    expect(dropped.ok).toBe(false);
    expect(dropped.failures[0]).toMatchObject({
      invariant: "the add-on records every new entry",
      phase: "step",
    });

    // A rule that opts in to `immediate` sees the state before the redelivery.
    const early = await checkInvariants({ addon: recorder(false), ...recorded(true) });
    expect(early.ok).toBe(false);
    expect(early.failures[0]?.trace).not.toContain(
      "Clockify redelivered NEW_TIME_ENTRY (attempt 2, succeeded)",
    );
  });

  it("ends a queued rate limit before the redelivery, but reports a delivery Clockify gave up on", async () => {
    const limited = await checkInvariants({
      addon: recorder(false),
      ...recorded(false),
      faults: [{ kind: "clockify-429", operation: "timeEntries.get", remaining: 2 }],
      runs: 1,
      length: 1,
    });
    expect(limited.ok, formatInvariantReport(limited)).toBe(true);

    const report = await checkInvariants({
      addon: recorder(false),
      ...recorded(false),
      // A sustained outage outlasts the redeliveries, unlike a rate limit. On the measured schedule
      // (60 s, 11 min, 31 min, then every 31 min for 24 hours) Clockify makes 49 attempts.
      faults: [{ kind: "server-error", operation: "timeEntries.get", remaining: 49 }],
      runs: 1,
      length: 1,
    });
    expect(report.ok).toBe(false);
    expect(report.failures[0]?.trace).toContain(
      "Clockify gave up on NEW_TIME_ENTRY after 49 attempts",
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
    expect(world.timeZone).toBe(installer.settings.timeZone);
    return { timeZone: installer.settings.timeZone, now: world.clock.now() };
  }

  /** What each run of an idle suite starts with. */
  async function settings(options: Partial<CheckInvariantsOptions> = {}) {
    const seen: (ReturnType<typeof settingOf> & { seed: number })[] = [];
    const report = await checkInvariants({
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
    expect(drawn).toEqual(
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
              for await (const entry of timeEntriesIn(ctx.clockify, window, { userId }))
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
    const report = await checkInvariants({ addon: dayHours(true), ...logged });
    expect(report.ok).toBe(false);
    const [failure] = report.failures;
    expect(failure).toMatchObject({
      invariant: "a day's hours are the hours of the entries that start in that UTC day",
      phase: "step",
    });
    expect(ZONES.slice(1)).toContain(failure!.timeZone);
    expect(Number.isFinite(Date.parse(failure!.startedAt))).toBe(true);
    expect(formatInvariantReport(report)).toContain(
      `Replay with seed ${failure!.seed} and runs 1: the installing user is in ${failure!.timeZone} ` +
        `and Clockify's clock starts at ${failure!.startedAt}.`,
    );

    // The seed alone replays the run, zone and start included.
    const replayed = await checkInvariants({
      addon: dayHours(true),
      ...logged,
      seed: failure!.seed,
      runs: 1,
    });
    expect(replayed.failures).toEqual(report.failures);
    // The same steps with the installing user in UTC hide the mistake.
    const inUtc = await checkInvariants({
      addon: dayHours(true),
      ...logged,
      seed: failure!.seed,
      runs: 1,
      emulator: { timeZone: "UTC" },
    });
    expect(inUtc.ok, formatInvariantReport(inUtc)).toBe(true);
  });

  it("passes the same add-on once it reads through timeEntriesIn", async () => {
    const report = await checkInvariants({ addon: dayHours(false), ...logged });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });
});
