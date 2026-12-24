import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  component,
  defineAddon,
  forEachRecord,
  job,
  json,
  listAll,
  redefineAddon,
  webhook,
  writeOnce,
  type CompiledAddon,
} from "../src/define";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import { EVERYDAY_FAULTS } from "../src/testing/everyday-faults";
import {
  checkInvariants,
  defineInvariants,
  formatInvariantReport,
  INVARIANT_OWN_CHANGE,
  INVARIANT_PAGES,
  INVARIANT_PERSON_EDIT,
  INVARIANT_REST,
  type CheckInvariantsOptions,
  type InvariantFault,
  type InvariantWorld,
} from "../src/testing";
import { bareWorld, worldWith } from "./bare-world";

const base = { name: "Everyday", baseUrl: "https://everyday.example", store: "sqlite" } as const;
const EVENTS = [
  "NEW_TIME_ENTRY",
  "TIMER_STOPPED",
  "TIME_ENTRY_UPDATED",
  "TIME_ENTRY_SPLIT",
  "TIME_ENTRY_DELETED",
  "TIME_ENTRY_RESTORED",
] as const;

type Entry = {
  id: string;
  userId: string;
  description?: string | null;
  timeInterval: { start: string; end?: string | null };
};
const entriesOf = (world: InvariantWorld) => world.clock.state.entries as Entry[];
const stored = async (world: InvariantWorld) =>
  new Map(
    (
      await world.db.run({
        sql: "SELECT item_key, value_json FROM clockify_addon_data WHERE workspace_id = ? AND collection = 'ends'",
        params: [world.workspaceId],
      } as never)
    ).map((row) => [String(row.item_key), JSON.parse(String(row.value_json)) as string | null]),
  );
const nothing = { name: "nothing happens", run() {} };

/** An add-on that keeps the end of each entry that Clockify reports. */
const keeper = (bug?: "trusts the delivery" | "drops a new entry") =>
  defineAddon({
    ...base,
    key: "keeper",
    webhooks: {
      entries: webhook({
        events: EVENTS,
        uses: ["timeEntries.get"],
        async handler(ctx) {
          const { id, timeInterval } = ctx.payload as unknown as Entry;
          let end: string | null | undefined = timeInterval.end ?? null;
          if (bug !== "trusts the delivery")
            try {
              const now = await ctx.clockify.timeEntries.get({ timeEntryId: id });
              end = now.timeInterval.end ?? null;
            } catch (error) {
              if (bug !== "drops a new entry" && ctx.event !== "TIME_ENTRY_DELETED") throw error;
              end = undefined;
            }
          else if (ctx.event === "TIME_ENTRY_DELETED") end = undefined;
          if (end === undefined) await ctx.storage.delete("ends", id);
          else await ctx.storage.put("ends", id, end);
        },
      }),
    },
  });
const before = new WeakMap<object, Set<string>>();
const kept = defineInvariants({
  setup: (world) => void before.set(world.clock, new Set(entriesOf(world).map(({ id }) => id))),
  invariants: [
    {
      name: "the add-on has each new entry as Clockify has it",
      async check(world) {
        const ends = await stored(world);
        const made = entriesOf(world).filter(({ id }) => !before.get(world.clock)!.has(id));
        world.compared(made.length, "an entry that a person saved after the installation");
        const wrong = made.find(({ id, timeInterval }) => {
          const end = ends.get(id);
          return (
            end === undefined ||
            Date.parse(end ?? "1970") !== Date.parse(timeInterval.end ?? "1970")
          );
        });
        return wrong && `${wrong.id} ends ${wrong.timeInterval.end}, not ${ends.get(wrong.id)}.`;
      },
    },
  ],
  steps: [nothing],
});

/** An add-on whose hourly job counts the entries of each person, and whose page shows the counts. */
const counter = (kind?: "first page" | "stops" | "one name" | "in parts") =>
  defineAddon({
    ...base,
    key: "counter",
    jobs: {
      count: job({
        every: "hour",
        concurrency: "one-per-workspace",
        uses: ["users.list", "timeEntries.listForUser"],
        async run(ctx) {
          const users = await listAll(ctx.clockify.users.list, {
            status: "ALL",
            "include-roles": false,
          });
          const count = async ({ id }: { id: string }) => {
            const list = ctx.clockify.timeEntries.listForUser;
            const entries =
              kind === "first page"
                ? await list({ userId: id, "page-size": 50 })
                : await listAll(list, { userId: id });
            await ctx.storage.put("ends", id, String(entries.length));
            if (kind === "in parts") await ctx.storage.put("read", id, ctx.now());
          };
          if (kind === "stops") for (const user of users) await count(user);
          else if (kind === "in parts") {
            // The three people that wait the longest.
            const { items } = await ctx.storage.list<number>("read");
            const read = new Map(items.map(({ key, value }) => [key, value]));
            const waited = ({ id }: { id: string }) => read.get(id) ?? 0;
            await forEachRecord(users.sort((a, b) => waited(a) - waited(b)).slice(0, 3), count);
          } else await forEachRecord(users, count);
        },
      }),
    },
    components: {
      people: component.sidebar({
        label: "People",
        uses: ["users.list"],
        async handler(ctx) {
          const names = (
            await listAll(ctx.clockify.users.list, { status: "ALL", "include-roles": false })
          ).map(({ name }) => name);
          if (kind === "one name" && new Set(names).size < names.length)
            throw new Error("Two people have one name.");
          return new Response(`<p>${names.length}</p>`, {
            headers: { "content-type": "text/html" },
          });
        },
      }),
    },
  });
const counted = defineInvariants({
  invariants: [],
  settled: [
    {
      name: "the add-on counts the entries that Clockify holds",
      async check(world) {
        const counts = await stored(world);
        world.compared(counts.size, "a person whose entries the job counted");
        for (const [userId, count] of counts) {
          const held = entriesOf(world).filter((entry) => entry.userId === userId).length;
          if (Number(count) !== held) return `${userId} has ${held} entries, not ${count}.`;
        }
        return undefined;
      },
    },
  ],
  steps: [nothing],
  settle: async (world) => void (await world.runSchedules()),
});

/** An add-on that marks each entry as billable. */
const marker = (bug?: "stale") =>
  defineAddon({
    ...base,
    key: "marker",
    webhooks: {
      entries: webhook({
        events: ["NEW_TIME_ENTRY"],
        uses: ["timeEntries.get", "timeEntries.update"],
        async handler(ctx) {
          const timeEntryId = (ctx.payload as unknown as Entry).id;
          const get = () => ctx.clockify.timeEntries.get({ timeEntryId });
          const write = (entry: Awaited<ReturnType<typeof get>>) =>
            ctx.clockify.timeEntries.update({
              timeEntryId,
              body: timeEntryUpdate.body(entry as never, { billable: true }),
            } as never);
          if (bug) {
            const entry = await get();
            await writeOnce(() => write(entry));
          } else await writeOnce(write, { read: get });
        },
      }),
    },
  });
const marked = defineInvariants({
  setting: { plan: "PRO" },
  invariants: [],
  steps: [nothing],
});

const PLANTED: readonly {
  readonly bug: string;
  readonly wrong: CompiledAddon;
  readonly right: CompiledAddon;
  readonly suite: Omit<CheckInvariantsOptions, "addon">;
  readonly breaks: string;
}[] = [
  {
    bug: "stores what a delivery says, though a later one came first",
    wrong: keeper("trusts the delivery"),
    right: keeper(),
    suite: kept,
    breaks: "the add-on has each new entry as Clockify has it",
  },
  {
    bug: "takes a new entry that Clockify does not show yet for a deleted one",
    wrong: keeper("drops a new entry"),
    right: keeper(),
    suite: kept,
    breaks: "the add-on has each new entry as Clockify has it",
  },
  {
    bug: "reads one page of a person's entries",
    wrong: counter("first page"),
    right: counter(),
    suite: counted,
    breaks: "the add-on counts the entries that Clockify holds",
  },
  {
    bug: "stops the job at the first person whose requests fail",
    wrong: counter("stops"),
    right: counter(),
    suite: counted,
    breaks: INVARIANT_REST,
  },
  {
    bug: "breaks its page when two people have one name",
    wrong: counter("one name"),
    right: counter(),
    suite: counted,
    breaks: INVARIANT_PAGES,
  },
  {
    bug: "sends an update again with what it read before the wait",
    wrong: marker("stale"),
    right: marker(),
    suite: marked,
    breaks: INVARIANT_PERSON_EDIT,
  },
];

describe("the steps, records and faults of every suite", { timeout: 120_000 }, () => {
  it.each(PLANTED)("finds an add-on that $bug", async ({ wrong, right, suite, breaks }) => {
    const report = await checkInvariants({ addon: wrong, ...suite });
    expect(report.failures[0]?.invariant, formatInvariantReport(report)).toBe(breaks);
    // The seed alone replays it.
    const { seed } = report.failures[0]!;
    const replayed = await checkInvariants({ addon: wrong, ...suite, seed, runs: 1 });
    expect(replayed.failures[0]?.invariant).toBe(breaks);
    // The steps of the author do not reach the bug.
    const alone = await checkInvariants({ addon: wrong, ...suite, ...bareWorld });
    expect(alone.failures).toEqual([]);

    const fixed = await checkInvariants({ addon: right, ...suite });
    expect(fixed.ok, formatInvariantReport(fixed)).toBe(true);
  });

  it("reports what ran, what each fault met and what the author left out", async () => {
    const report = await checkInvariants({
      addon: counter(),
      ...counted,
      steps: [{ name: "a visitor waits", run() {} }],
      faults: [{ kind: "clockify-429", operation: "users.list", retryAfter: 0 }],
      defaults: {
        "a year passes": { leaveOut: "The workspace is deleted after a month" },
        "a week passes": { weight: 5 },
      },
      runs: 20,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(report.steps["a visitor waits"]).toBe(240);
    expect(report.steps["a week passes"]).toBeGreaterThan(report.steps["a month passes"]!);
    expect(report.steps).not.toHaveProperty("a year passes");
    expect(report.faults["clockify-429 users.list"]).toBeGreaterThan(0);
    expect(report.faults["one operation fails while the others work"]).toBeGreaterThan(0);
    // A fault that does not fit the add-on is not there: it gets no delivery and sends no write.
    expect(report.faults).not.toHaveProperty("a delivery comes twice");
    expect(report.faults).not.toHaveProperty("Clockify refuses a write");
    expect(report.leftOut).toContainEqual({
      name: "a year passes",
      reason: "The workspace is deleted after a month",
    });
    // An agent reads the text after each run, so it stays short when every rule holds.
    const text = formatInvariantReport(report);
    expect(text.split("\n").length).toBeLessThan(6);
    expect(text).toMatch(/^Left out, with the reasons in report\.leftOut: .*a year passes/m);
  });

  it("runs a Worker with D1 on SQLite, with the line of the page about offline tests", async () => {
    const page = new URL(
      "../../create-clockify-addon/skill/references/offline-test.md",
      import.meta.url,
    );
    expect(await readFile(page, "utf8")).toContain(
      'const onSqlite = redefineAddon(addon, { runtime: "node", store: "sqlite" });',
    );
    const built = counter();
    const addon = redefineAddon(built, { runtime: "worker", store: "d1" });
    expect(addon.definition).toMatchObject({ runtime: "worker", store: "d1" });
    const onSqlite = redefineAddon(addon, { runtime: "node", store: "sqlite" });
    expect(onSqlite.definition.jobs).toEqual(built.definition.jobs);
    const report = await checkInvariants({ addon: onSqlite, ...counted, runs: 1 });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  it("names a default step that the emulator cannot answer, and does not blame the add-on", async () => {
    const copier = defineAddon({
      ...base,
      key: "copier",
      webhooks: {
        entries: webhook({
          events: ["NEW_TIME_ENTRY"],
          uses: ["timeEntries.create"],
          async handler(ctx) {
            const { description, timeInterval } = ctx.payload as unknown as Entry;
            const { start, end } = timeInterval;
            if (!end || description === "Copy") return;
            // No recording shows what Clockify does with an empty text in place of the type.
            const body = { start, end, description: "Copy", type: "" as "REGULAR" };
            await ctx.clockify.timeEntries.create({ body });
          },
        }),
      },
    });
    const write = "webhooks.entries timeEntries.create";
    const check = (more: object) =>
      checkInvariants({
        addon: copier,
        invariants: [],
        steps: [nothing],
        emulator: { decisions: "recorded" },
        ...more,
      });
    const silent = await check({});
    expect(silent).toMatchObject({ ok: false, untried: [write] });
    expect(formatInvariantReport(silent)).toMatch(
      /^webhooks\.entries tried its write timeEntries\.create, but the emulator cannot answer timeEntries\.create/m,
    );
    expect(formatInvariantReport(silent)).not.toContain("never made its write");
    // The emulator refuses every copy, so no run makes this write.
    const report = await check({ untriedWrites: { [write]: "The emulator cannot answer it" } });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(report.refusals).toEqual([]);
    expect(report.leftOut.map(({ name, reason }) => `${name}: ${reason}`).join("\n")).toMatch(
      /^a person .*: the emulator cannot answer timeEntries\.create/m,
    );
  });

  it("does not blame a job that takes a part of the people in each run", async () => {
    const report = await checkInvariants({
      addon: counter("in parts"),
      ...counted,
      async settle(world) {
        const people = (world.clock.state.users as object[]).length;
        for (let read = 0; read < people; read += 3) await world.runSchedules();
      },
      defaults: { "one big workspace": { leaveOut: "Each run takes three people" } },
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(report.faults["the requests of one record fail"]).toBeGreaterThan(0);
  });

  it("starts the add-on again when Clockify refuses the entry of the weeks without it", async () => {
    const report = await checkInvariants({
      addon: counter(),
      ...counted,
      // The people of the default steps give no tag.
      emulator: { settings: { forceTags: true } },
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(report.leftOut).toContainEqual({
      name: "the add-on is down for three weeks",
      reason: expect.stringMatching(/^Clockify refuses POST/),
    });
  });

  it("ends when a settle complains about a job that the emulator refused in a default step", async () => {
    const DAY = 24 * 3_600_000;
    let runs = 0;
    const report = await checkInvariants({
      addon: counter(),
      ...counted,
      setup() {
        if (++runs > 200) throw new Error("The harness plays one run again and again.");
      },
      // Some days after the installation the emulator has no answer.
      async transport(request, next, world) {
        const days = (world.clock.now() - Date.parse(world.setting.now)) / DAY;
        if (days < 3) return next(request);
        const headers = { "X-Clockify-Emulator": "unknown" };
        return Response.json({ message: "a later week" }, { status: 501, headers });
      },
      async settle(world) {
        for (const { status } of await world.runSchedules())
          if (status !== "succeeded") throw new Error(`The job ended ${status}.`);
      },
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(report.leftOut).toContainEqual({
      name: "a week passes",
      reason: "the emulator cannot answer a later week",
    });
  });

  it("does not blame a rule that deliveries alone keep for a delivery that the suite lost", async () => {
    // The step of the suite makes no delivery, so its fault is still there when a default step changes an entry.
    const { invariants, setup, steps } = kept;
    const report = await checkInvariants({
      addon: redefineAddon(keeper(), {
        jobs: {
          again: job({
            every: "hour",
            concurrency: "one-per-workspace",
            uses: ["users.list", "timeEntries.listForUser"],
            async run(ctx) {
              const users = await listAll(ctx.clockify.users.list, {
                status: "ALL",
                "include-roles": false,
              });
              await forEachRecord(users, async ({ id: userId }) => {
                const entries = await listAll(ctx.clockify.timeEntries.listForUser, { userId });
                for (const { id, timeInterval } of entries)
                  await ctx.storage.put("ends", id, timeInterval.end ?? null);
              });
            },
          }),
        },
      }),
      setup,
      steps,
      invariants: [],
      settled: invariants.map((rule) => ({ ...rule, delivered: true })),
      settle: async (world) => void (await world.runSchedules()),
      faults: [{ kind: "webhook-lost" }],
      faultRate: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    // A default fault loses a delivery too. The rules then wait for the job.
    expect(report.faults["a delivery never comes"]).toBeGreaterThan(0);
  });

  it("keeps a fault of the suite away from a rule that it asks before a default step", async () => {
    const addon = defineAddon({
      ...base,
      key: "tags",
      webhooks: { entries: webhook({ events: EVENTS, handler: () => undefined }) },
      actions: (action) => ({
        tags: action({
          uses: ["tags.list"],
          handler: async (ctx) => json({ tags: (await ctx.clockify.tags.list()).length }),
        }),
      }),
    });
    // The add-on breaks nothing, so nothing needs a repair, with a fault that no step meets or without one.
    const repairs = async (faults: readonly InvariantFault[]) => {
      let settles = 0;
      const report = await checkInvariants({
        addon,
        steps: [nothing],
        invariants: [],
        settled: [
          {
            name: "the tags open",
            delivered: true,
            async check(world) {
              world.compared(1, "a list of tags");
              return (await world.action("/actions/tags")).status === 200;
            },
          },
        ],
        settle: () => void settles++,
        faults,
        faultRate: 1,
        runs: 1,
      });
      expect(report.ok, formatInvariantReport(report)).toBe(true);
      return settles;
    };
    expect(await repairs([{ kind: "server-error", operation: "tags.list" }])).toBe(
      await repairs([]),
    );
  });

  describe("a rule in settled that the hourly job keeps", () => {
    /** Two steps, and what ran by the time of the last look at the rule. */
    const looked = async (
      rule: { holds: (done: readonly string[]) => boolean; delivered?: boolean },
      runs = 1,
    ) => {
      const done: string[] = [];
      const report = await checkInvariants({
        addon: defineAddon({
          ...base,
          key: "hourly",
          jobs: { sum: job({ every: "hour", run: () => void done.push("job") }) },
        }),
        ...bareWorld,
        steps: [{ name: "a person does something", run: () => void done.push("step") }],
        invariants: [],
        settled: [
          {
            name: "the job knows the last step",
            delivered: rule.delivered,
            check(world) {
              world.compared(1, "a step");
              return rule.holds(done);
            },
          },
        ],
        runs,
        length: 2,
      });
      return { done, report };
    };

    it("gets a scheduled run when it does not hold yet and the suite has no settle", async () => {
      const { done, report } = await looked({ holds: (all) => all.at(-1) === "job" });
      expect(report.ok, formatInvariantReport(report)).toBe(true);
      expect(done).toEqual(["step", "step", "job"]);
    });

    it("gets none when it holds, so a suite that counts the runs of its jobs stays right", async () => {
      const { done, report } = await looked({ holds: (all) => !all.includes("job") });
      expect(report.ok, formatInvariantReport(report)).toBe(true);
      expect(done).toEqual(["step", "step"]);
    });

    it("gets none when the deliveries alone must keep it", async () => {
      const { done, report } = await looked({
        holds: (all) => all.at(-1) === "job",
        delivered: true,
      });
      expect(report.failures).toMatchObject([
        { invariant: "the job knows the last step", phase: "settled" },
      ]);
      expect(done).not.toContain("job");
    });
  });

  it("holds the time zone and the week start that the suite holds", async () => {
    const seen = new Set<string>();
    await checkInvariants({
      addon: counter(),
      ...counted,
      setting: { timeZone: "Asia/Kolkata", weekStart: "SUNDAY" },
      invariants: [
        {
          name: "the world stays",
          check(world) {
            world.compared(1, "a world");
            seen.add(`${world.clock.environment().timeZone} ${world.setting.weekStart}`);
          },
        },
      ],
    });
    expect([...seen]).toEqual(["Asia/Kolkata SUNDAY"]);
  });

  it("refuses a default that does not exist, and a choice without a reason or a weight", async () => {
    const choose = (defaults: object) =>
      checkInvariants({ addon: counter(), ...counted, defaults: defaults as never });
    await expect(choose({ "a day passes": { weight: 2 } })).rejects.toThrow(
      /defaults has no option "a day passes"/,
    );
    await expect(choose({ "a week passes": { leaveOut: " " } })).rejects.toThrow(/leaveOut reason/);
    await expect(choose({ "a week passes": { weight: 0 } })).rejects.toThrow(/whole weight from 1/);
    await expect(choose({ "a week passes": {} })).rejects.toThrow(/a weight or a leaveOut reason/);
    await expect(choose({ "one big workspace": { weight: 2 } })).rejects.toThrow(/has no weight/);
  });
});

describe("a delivery that the harness repeats", () => {
  /** Deliver one webhook during a fault, and give the answers of the add-on, the pauses in minutes and the keys. */
  async function delivered(fault: string, status: number) {
    const waits: number[] = [];
    const keys: (string | null)[] = [];
    const time = { advance: async (ms: number) => void waits.push(ms / 60_000) };
    const trouble = EVERYDAY_FAULTS.find(({ name }) => name === fault)!.start({
      hit() {},
      time,
    } as never);
    const request = new Request("https://addon.example/webhooks/entries", {
      method: "POST",
      headers: { "idempotency-key": "first" },
      body: "{}",
    });
    await trouble.deliver!(request, async (sent) => {
      expect(await sent.text()).toBe("{}");
      keys.push(sent.headers.get("idempotency-key"));
      return new Response(null, { status });
    });
    await trouble.end?.();
    return { waits, keys };
  }

  it("comes again as Clockify documents it while the add-on refuses it, the last time after 72 hours", async () => {
    const { waits, keys } = await delivered("a delivery comes late", 503);
    // Ten minutes late, and then the repeats.
    expect(waits).toEqual([10, 1, 11, 31, 72 * 60]);
    expect(keys).toHaveLength(5);
  });

  // In the recorded redeliveries no key came twice, so a handler that skips a key it has seen does the work twice.
  it.each([
    ["a delivery comes late", 503, 5],
    ["a delivery comes twice", 204, 2],
  ])("has an idempotency key of its own each time: %s", async (fault, status, attempts) => {
    const { keys } = await delivered(fault, status);
    expect(keys).toHaveLength(attempts);
    expect(keys).not.toContain(null);
    expect(new Set(keys).size).toBe(attempts);
  });
});

describe("a rule that had nothing to compare", { timeout: 60_000 }, () => {
  const rule = (check: (world: InvariantWorld) => unknown) =>
    checkInvariants({
      ...bareWorld,
      addon: counter(),
      invariants: [{ name: "a long entry is flagged", check }],
      steps: [nothing],
      runs: 2,
      length: 2,
    });

  it("fails the run and names the record that was missing", async () => {
    const report = await rule((world) => {
      const long = entriesOf(world).filter(({ id }) => id === "none");
      world.compared(long.length, "an entry longer than the threshold");
    });
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(false);
    expect(report.unproved).toEqual([
      { invariant: "a long entry is flagged", missing: "an entry longer than the threshold" },
    ]);
    expect(formatInvariantReport(report)).toContain(
      'Invariant "a long entry is flagged" proved nothing: in 2 runs it compared no record. Missing: an entry longer than the threshold.',
    );
  });

  it("fails the run of a rule that says nothing, and tells what to call", async () => {
    const report = await rule(() => undefined);
    expect(report.ok).toBe(false);
    expect(formatInvariantReport(report)).toContain("call world.compared(");
  });

  it("counts the records of a rule that had some", async () => {
    const report = await rule((world) => world.compared(3, "an entry"));
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    // Two runs with a check after the installation, after each of two steps and at the end.
    expect(report.compared).toEqual({ "a long entry is flagged": 24 });
  });
});

describe("a list in which no record can go", { timeout: 60_000 }, () => {
  const LISTS = [
    "a record goes while a list is read",
    "a record goes while a list is read, and the second look fails",
  ] as const;
  const readerOf = (operation: "users.list" | "tags.list") =>
    checkInvariants({
      addon: defineAddon({
        ...base,
        key: "reader",
        jobs: {
          read: job({
            every: "hour",
            uses: [operation],
            async run(ctx) {
              const clockify = ctx.clockify as unknown as {
                users: { list(): Promise<unknown> };
                tags: { list(): Promise<unknown> };
              };
              await (operation === "users.list" ? clockify.users.list() : clockify.tags.list());
            },
          }),
        },
      }),
      ...worldWith("a week passes", ...LISTS),
      invariants: [],
      steps: [nothing],
      runs: 1,
      length: 2,
    });

  it("is left out with the reason, and does not count as a fault that never came", async () => {
    const report = await readerOf("users.list");
    expect(report.leftOut).toEqual(
      expect.arrayContaining(
        LISTS.map((name) => ({ name, reason: expect.stringContaining("reads no list of") })),
      ),
    );
    expect(formatInvariantReport(report)).not.toMatch(/Never came: .*a record goes/);
  });

  it("still says that the fault never came when the add-on reads such a list", async () => {
    const report = await readerOf("tags.list");
    expect(formatInvariantReport(report)).toMatch(
      /Never came: .*a record goes while a list is read/,
    );
  });
});

describe("a write that no run made", { timeout: 60_000 }, () => {
  const WRITE = "webhooks.entries timeEntries.update";
  /** An add-on that makes a new entry billable when it is as long as `minutes` says. */
  const marker = (minutes: number) =>
    defineAddon({
      ...base,
      key: "marker",
      webhooks: {
        entries: webhook({
          events: ["NEW_TIME_ENTRY"],
          uses: ["timeEntries.get", "timeEntries.update"],
          async handler(ctx) {
            const { id: timeEntryId } = ctx.payload as unknown as Entry;
            await writeOnce(
              (entry) =>
                ctx.clockify.timeEntries.update({
                  timeEntryId,
                  body: timeEntryUpdate.body(entry as never, { billable: true }),
                } as never),
              {
                async read() {
                  const entry = await ctx.clockify.timeEntries.get({ timeEntryId });
                  const { start, end } = entry.timeInterval;
                  const long = Date.parse(end!) - Date.parse(start!) >= minutes * 60_000;
                  return long ? entry : undefined;
                },
              },
            );
          },
        }),
      },
    });
  const check = (minutes: number, options: Partial<CheckInvariantsOptions> = {}) =>
    checkInvariants({
      ...worldWith("a person logs an entry"),
      addon: marker(minutes),
      setting: { plan: "PRO" },
      invariants: [],
      steps: [nothing],
      runs: 2,
      length: 2,
      ...options,
    });
  const YEAR = 365 * 24 * 60;

  it("fails the check and names its handler and what to do", async () => {
    const report = await check(YEAR);
    expect(report).toMatchObject({ ok: false, failures: [], untried: [WRITE] });
    expect(formatInvariantReport(report)).toContain(
      "webhooks.entries never made its write timeEntries.update in 2 runs, so no rule saw what it does.",
    );
  });

  it("passes when the suite says why, and the report repeats the reason", async () => {
    const reason = "Nobody works for a year without a break";
    const report = await check(YEAR, { untriedWrites: { [WRITE]: reason } });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(report.leftOut).toContainEqual({ name: WRITE, reason });
  });

  it.each(["", "  "])("needs a reason in words, not %j", async (reason) => {
    await expect(check(YEAR, { untriedWrites: { [WRITE]: reason } })).rejects.toThrow(
      `untriedWrites: ${JSON.stringify(WRITE)} needs a reason in words.`,
    );
  });

  it("is counted when Clockify took it, and then a reason against it is wrong", async () => {
    const made = await check(0);
    expect(made.ok, formatInvariantReport(made)).toBe(true);
    expect(made.writes[WRITE]).toBeGreaterThan(0);
    const report = await check(0, { untriedWrites: { [WRITE]: "The emulator has no answer" } });
    expect(report.ok).toBe(false);
    expect(formatInvariantReport(report)).toContain("Remove the line.");
  });

  it("is a write that Clockify refused each time", async () => {
    const report = await check(0, {
      transport: async (request, next) =>
        request.method === "PUT"
          ? Response.json({ message: "The entry is locked", code: 4030 }, { status: 403 })
          : next(request),
    });
    expect(report.untried, formatInvariantReport(report)).toEqual([WRITE]);
  });

  it("needs the name of a write that a handler declares", async () => {
    const untriedWrites = { "webhooks.entries tags.create": "The add-on has no tags" };
    await expect(check(0, { untriedWrites })).rejects.toThrow(
      /untriedWrites has no option "webhooks.entries tags.create"/,
    );
  });
});

describe("a change of the add-on", { timeout: 60_000 }, () => {
  /** An add-on that gives each entry a number in its description. */
  const numbering = (looks: boolean, handled: () => void = () => undefined) =>
    defineAddon({
      ...base,
      key: "numbering",
      webhooks: {
        entries: webhook({
          events: ["NEW_TIME_ENTRY", "TIME_ENTRY_UPDATED"],
          uses: ["timeEntries.get", "timeEntries.update"],
          async handler(ctx) {
            handled();
            const { id: timeEntryId } = ctx.payload as unknown as Entry;
            const number = `#${timeEntryId.slice(-4)}`;
            await writeOnce(
              (entry) =>
                ctx.clockify.timeEntries.update({
                  timeEntryId,
                  body: timeEntryUpdate.body(entry as never, {
                    description: `${number} ${entry.description}`,
                  }),
                } as never),
              {
                async read() {
                  const entry = await ctx.clockify.timeEntries.get({ timeEntryId });
                  return looks && entry.description?.startsWith(number) ? undefined : entry;
                },
              },
            );
          },
        }),
      },
    });
  const check = (addon: CompiledAddon, steps: CheckInvariantsOptions["steps"] = [nothing]) =>
    checkInvariants({
      ...worldWith("a person logs an entry"),
      addon,
      setting: { plan: "PRO" },
      invariants: [],
      steps,
      runs: 1,
      length: 2,
    });

  it("fails the check when its own delivery leads to the next one without end", async () => {
    let handled = 0;
    const report = await check(numbering(false, () => handled++));
    expect(report.failures, formatInvariantReport(report)).toMatchObject([
      { invariant: INVARIANT_OWN_CHANGE, phase: "step" },
    ]);
    expect(report.failures[0]!.message).toMatch(
      /^The add-on got TIME_ENTRY_UPDATED for [0-9a-f]{24}, which it had changed itself, and changed something for it again, 12 times in a row\./,
    );
    // Each run of the search for the simplest world ends as early.
    expect(handled).toBeLessThan(1_000);
  });

  it("passes when the add-on looks before it writes", async () => {
    const report = await check(numbering(true));
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  it("passes when a person undoes it again and again", async () => {
    const undo = {
      name: "a person writes the same text 25 times",
      async run(world: InvariantWorld) {
        const entries = `${world.clock.url}/workspaces/${world.workspaceId}/time-entries`;
        const save = async (method: string, url: string) => {
          const response = await world.userFetch()(url, {
            method,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              start: "2026-01-05T08:00:00Z",
              end: "2026-01-05T09:00:00Z",
              description: "Lunch",
            }),
          });
          expect(response.ok).toBe(true);
          return (await response.json()) as Entry;
        };
        const { id } = await save("POST", entries);
        for (let count = 0; count < 25; count++) await save("PUT", `${entries}/${id}`);
        expect(entriesOf(world).find((entry) => entry.id === id)?.description).toMatch(
          /^#.* Lunch$/,
        );
      },
    };
    const report = await check(numbering(true), [undo]);
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });

  it("passes when it makes many changes for one delivery", async () => {
    const versions = defineAddon({
      ...base,
      key: "versions",
      webhooks: {
        entries: webhook({
          events: ["NEW_TIME_ENTRY", "TIME_ENTRY_UPDATED"],
          uses: ["timeEntries.get", "timeEntries.update"],
          async handler(ctx) {
            if (ctx.event === "TIME_ENTRY_UPDATED") return;
            const { id: timeEntryId } = ctx.payload as unknown as Entry;
            const entry = await ctx.clockify.timeEntries.get({ timeEntryId });
            for (let version = 1; version <= 25; version++)
              await ctx.clockify.timeEntries.update({
                timeEntryId,
                body: timeEntryUpdate.body(entry as never, { description: `Version ${version}` }),
              } as never);
          },
        }),
      },
    });
    const report = await check(versions);
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(report.writes["webhooks.entries timeEntries.update"]).toBeGreaterThanOrEqual(25);
  });
});

it("says that a step changed a record of the harness, when the emulator has no answer to it", async () => {
  const report = await checkInvariants({
    ...worldWith("the ordinary records of a workspace"),
    addon: counter(),
    invariants: [],
    steps: [
      {
        name: "an admin saves a project",
        async run(world) {
          const projects = world.clock.state.projects as {
            id: string;
            name: string;
            clientId?: string;
          }[];
          // Another project of the harness has the same name and no client.
          const { id, name } = projects.find(({ id, clientId }) => clientId && world.everyday(id))!;
          await world.userFetch()(
            `${world.clock.url}/workspaces/${world.workspaceId}/projects/${id}`,
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ name, clientId: "", isPublic: true }),
            },
          );
        },
      },
    ],
    runs: 1,
    length: 1,
  });
  expect(report.failures[0]?.message).toMatch(
    / got no answer\. The emulator cannot answer projects\.update .* The harness made (eda1[0-9a-f]{20})\. Choose a record of your own: world\.everyday\(id\) is false for it\./,
  );
});
