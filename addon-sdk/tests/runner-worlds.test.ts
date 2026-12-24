import { describe, expect, it, vi } from "vitest";
import {
  defineAddon,
  job,
  json,
  type AddonJobContext,
  type CompiledAddon,
  type WithOutside,
} from "../src/define";
import {
  checkInvariants,
  formatInvariantReport,
  INVARIANT_JOB_PROGRESS,
  INVARIANT_NAMES,
  timeEntrySteps,
  type CheckInvariantsOptions,
  type InvariantSetting,
  type InvariantStep,
  type InvariantWorld,
} from "../src/testing";
import { FIRST_REFUSED } from "../src/testing/messages";
import { bareWorld, worldWith } from "./bare-world";

const base = {
  key: "runner-worlds",
  name: "Runner worlds",
  baseUrl: "https://runner.example",
} as const;
/** The testkit's emulator, whose changes the harness does not declare. */
type Acting = { act(change: string, input: object): Promise<unknown> };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const idle: InvariantStep = { name: "nothing happens", run() {} };
const plain = defineAddon({
  ...base,
  actions: (action) => ({ who: action({ handler: (ctx) => json({ userId: ctx.userId }) }) }),
});
const check = (options: Partial<CheckInvariantsOptions>) =>
  checkInvariants({
    ...bareWorld,
    addon: plain,
    invariants: [],
    steps: [idle],
    length: 1,
    faultRate: 0,
    ...options,
  });

describe("a mistake that shows in some worlds only", { timeout: 120_000 }, () => {
  const chat = { address: { url: "https://chat.example.com/api" }, sends: ["a reminder"] } as const;
  /** Its loop ends at the first refused message where the process is not in UTC. */
  const reminders = defineAddon({
    ...base,
    store: "sqlite",
    outside: { chat },
    delivery: { lostAnswer: "send-again" },
    jobs: {
      remind: job({
        every: "hour",
        async run(ctx: WithOutside<AddonJobContext, { chat: typeof chat }>) {
          const hour = Math.floor(ctx.now() / HOUR);
          for (const person of ["ana", "ben", "cleo"]) {
            const { status } = await ctx.deliver("chat", {
              id: `${person}-${hour}`,
              to: "messages",
              body: { person },
            });
            if (status === "refused" && new Date(ctx.now()).getTimezoneOffset() !== 0) return;
          }
        },
      }),
    },
  } as never) as CompiledAddon;
  const suite: Partial<CheckInvariantsOptions> = {
    addon: reminders,
    ...worldWith(FIRST_REFUSED.name),
    steps: [{ name: "an hour passes", run: (world) => world.runSchedules() }],
  };

  it("is found by the suite when the seed alone finds it, and needs that part of the world only", async () => {
    // The first seed has a process in UTC, where the loop goes on.
    expect((await check({ ...suite, runs: 1, seed: 1 })).ok).toBe(true);
    const report = await check({ ...suite, runs: 6, seed: 1 });
    expect(report.ok).toBe(false);
    expect(report.failures[0]!.needs).toEqual(["processTimeZone"]);
  });

  it("gives the simplest world for a page that asks for a job that does not exist", async () => {
    const page = (wrong: () => boolean) =>
      defineAddon({
        ...base,
        store: "sqlite",
        components: (component) => ({
          main: component.sidebar({
            async handler(ctx) {
              if (wrong()) await ctx.jobs.progress("wrong");
              return "ok";
            },
          }),
        }),
        jobs: { good: job({ run: (ctx) => ctx.progress({ done: 1, total: 1 }) }) },
        actions: (action) => ({
          good: action({ handler: async (ctx) => json(await ctx.jobs.start("good")) }),
        }),
      });
    const press: InvariantStep = {
      name: "good",
      async run(world) {
        const response = await world.action("/actions/good");
        await world.finished(((await response.json()) as { subjectId: string }).subjectId);
      },
    };
    const asked = async (wrong: () => boolean) => {
      const report = await check({ addon: page(wrong), steps: [press], runs: 1, seed: 2 });
      expect(report.failures.map(({ invariant }) => invariant)).toEqual([INVARIANT_JOB_PROGRESS]);
      return report.failures[0]!;
    };
    const away = await asked(() => new Date().getTimezoneOffset() !== 0);
    expect(away.needs).toEqual(["processTimeZone"]);
    const always = await asked(() => true);
    expect(always.needs).toEqual([]);
    expect(always.setting).toMatchObject({
      role: "owner",
      timeZone: "UTC",
      processTimeZone: "UTC",
    });
  });
});

describe("what a suite gives its worlds", { timeout: 120_000 }, () => {
  const settings = async (options: Partial<CheckInvariantsOptions>) => {
    const seen: (InvariantSetting & { twin: [string, string] })[] = [];
    await check({
      ...options,
      setup(world) {
        // A person's own week start is in the member profile; the list of people says MONDAY for everybody.
        const profiles = world.clock.state.memberProfiles as { id: string; weekStart: string }[];
        const installer = profiles.find(({ id }) => id === world.clock.userId)!;
        seen.push({
          ...world.setting,
          twin: [installer.weekStart, (world.clock.settings as { weekStart: string }).weekStart],
        });
      },
    });
    return seen;
  };

  it("keeps the week starts of the emulator's options, and `setting` goes before them", async () => {
    const ana = "64a1b2c3d4e5f60718293a4b";
    const emulator = {
      userId: ana,
      role: "admin",
      settings: { weekStart: "SATURDAY" },
      seed: {
        users: [
          {
            id: ana,
            name: "Ana",
            email: "ana@example.com",
            status: "ACTIVE",
            roles: [{ role: "WORKSPACE_ADMIN" }],
            settings: { weekStart: "SATURDAY", timeZone: "UTC" },
          },
        ],
      },
    };
    // Seed 2 draws other days for both.
    const drawn = await settings({ runs: 1, seed: 2 });
    expect([drawn[0]!.weekStart, drawn[0]!.workspaceWeekStart]).not.toContain("SATURDAY");
    const given = await settings({ runs: 1, seed: 2, emulator });
    expect(given[0]).toMatchObject({
      weekStart: "SATURDAY",
      workspaceWeekStart: "SATURDAY",
      twin: ["SATURDAY", "SATURDAY"],
    });
    const both = await settings({
      runs: 1,
      seed: 2,
      emulator,
      setting: { weekStart: "MONDAY", workspaceWeekStart: "SUNDAY" },
    });
    expect(both[0]!.twin).toEqual(["MONDAY", "SUNDAY"]);
  });

  it.each([
    ["Europe/Belgrade", "setting", {}],
    ["Europe/Belgrade", "emulator", {}],
    ["Australia/Sydney", "setting", {}],
    // The emulator takes its own option after the world.
    ["Australia/Sydney", "emulator", { setting: { timeZone: "America/New_York" } }],
  ])(
    "starts near a Monday or a clock change of the zone it holds: %s in %s",
    async (zone, at, more) => {
      const offset = (instant: number) => {
        const wall = new Date(instant).toLocaleString("sv-SE", { timeZone: zone });
        return Date.parse(`${wall.replace(" ", "T")}Z`) - Math.floor(instant / 1_000) * 1_000;
      };
      const near = { monday: 0, change: 0, neither: 0 };
      for (const { now, timeZone } of await settings({
        ...more,
        [at]: { timeZone: zone },
        runs: 20,
      })) {
        expect(timeZone).toBe(zone);
        const start = Date.parse(now);
        const monday =
          Math.abs(((start - 4 * DAY + 3.5 * DAY) % (7 * DAY)) - 3.5 * DAY) <= 3 * HOUR;
        const change = offset(start - 3 * HOUR - 60_000) !== offset(start + 3 * HOUR);
        near[change ? "change" : monday ? "monday" : "neither"]++;
      }
      expect(near.neither).toBe(0);
      expect(near.monday).toBeGreaterThan(0);
      expect(near.change).toBeGreaterThan(0);
    },
  );

  it("calls the reporter of `env` with each error of the add-on", async () => {
    const broken = defineAddon({
      ...base,
      actions: (action) => ({
        fail: action({
          handler() {
            throw new Error("boom");
          },
        }),
      }),
    });
    const onError = vi.fn();
    await check({
      addon: broken,
      runs: 1,
      env: { onError },
      steps: [
        {
          name: "a press",
          async run(world) {
            await world.action("/actions/fail");
          },
        },
      ],
    });
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "boom" }),
      expect.objectContaining({ source: expect.any(String) }),
    );
  });
});

describe("the people of a run", { timeout: 120_000 }, () => {
  it("cannot act when nobody was chosen", async () => {
    const acts = (as: object) =>
      check({
        runs: 1,
        steps: [
          {
            name: "somebody acts",
            async run(world) {
              await world.action("/actions/who", {}, as);
            },
          },
        ],
      });
    for (const key of ["user", "role"])
      expect(formatInvariantReport(await acts({ [key]: undefined }))).toContain(
        `world.action got no ${key} to act as.`,
      );
    expect((await acts({})).ok).toBe(true);
  });

  const reader = defineAddon({
    ...base,
    store: "sqlite",
    actions: (action) => ({
      people: action({
        uses: ["users.list"],
        async handler(ctx) {
          const people = await ctx.clockify.users.list({ "include-roles": false });
          return json(people.map(({ name }) => name));
        },
      }),
    }),
  });

  it("can be added by a step, complete enough for each read of the add-on", async () => {
    const seen: string[][] = [];
    const report = await check({
      addon: reader,
      runs: 1,
      steps: [
        {
          name: "Lea joins",
          async run(world) {
            const lea = world.addPerson({ name: "Lea" });
            expect(world.people()).toContain(lea);
            const response = await world.action("/actions/people");
            seen.push((await response.json()) as string[]);
          },
        },
      ],
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(seen).toEqual([expect.arrayContaining(["Lea"])]);
  });

  describe("whose time an admin closes", () => {
    const remover = defineAddon({
      ...base,
      store: "sqlite",
      actions: (action) => ({
        remove: action({
          body: { id: "string" },
          uses: ["timeEntries.delete"],
          async handler(ctx) {
            try {
              await ctx.clockify.timeEntries.delete({ timeEntryId: ctx.body.id });
              return json({ gone: true });
            } catch (error) {
              const { statusCode, body } = error as { statusCode: number; body: { code: number } };
              return json({ status: statusCode, code: body.code });
            }
          },
        }),
      }),
    });
    /** What a member gets for the deletion of an own entry after `close`, and what `close` said. */
    const answersAfter = async (
      close: (world: InvariantWorld, userId: string, start: number) => unknown,
      plan = "PRO",
    ) => {
      const seen: unknown[] = [];
      const report = await checkInvariants({
        addon: remover,
        invariants: [],
        setting: { plan, weekStart: "MONDAY" },
        runs: 1,
        length: 1,
        faultRate: 0,
        steps: [
          {
            name: "a member removes an entry",
            async run(world) {
              const entry = world.clock.state.entries.find(
                ({ userId, timeInterval }) =>
                  timeInterval.end &&
                  userId !== world.clock.userId &&
                  world.people().includes(userId),
              )!;
              const start = Date.parse(entry.timeInterval.start);
              const closed = await close(world, entry.userId, start);
              const removed = await world.action(
                "/actions/remove",
                { id: entry.id },
                { user: entry.userId },
              );
              seen.push(closed, await removed.json());
            },
          },
        ],
      });
      expect(report.failures, formatInvariantReport(report)).toEqual([]);
      return seen;
    };

    it("cannot change the entries of an approved week", async () => {
      const approve = (world: InvariantWorld, userId: string, start: number) =>
        world.approve(userId, start);
      expect(await answersAfter(approve)).toEqual([true, { status: 403, code: 4005 }]);
      expect(await answersAfter(approve, "BASIC")).toEqual([false, { gone: true }]);
      const twice = async (world: InvariantWorld, userId: string, start: number) => [
        await approve(world, userId, start),
        await approve(world, userId, start),
      ];
      expect(await answersAfter(twice)).toEqual([[true, false], { status: 403, code: 4005 }]);
    });

    it("cannot change an entry before the lock date", async () => {
      const lock = (after: number) => (world: InvariantWorld, _userId: string, start: number) =>
        world.lock(start + after);
      expect(await answersAfter(lock(1_000))).toEqual([true, { status: 403, code: 1003 }]);
      expect(await answersAfter(lock(-1_000))).toEqual([true, { gone: true }]);
      expect(await answersAfter(lock(1_000), "FREE")).toEqual([false, { gone: true }]);
      const undone = (world: InvariantWorld, _userId: string, start: number) =>
        world.lock(start + 1_000) && world.lock();
      expect(await answersAfter(undone)).toEqual([true, { gone: true }]);
    });

    it("stays so beside the steps of the harness", async () => {
      const report = await checkInvariants({
        addon: remover,
        invariants: [],
        runs: 6,
        length: 8,
        steps: [
          {
            name: "an admin closes the time so far",
            async run(world) {
              const person = world.random.pick(world.people());
              if (person) await world.approve(person, world.now());
              world.lock(world.now());
            },
          },
        ],
        untriedWrites: { "actions.remove timeEntries.delete": "This suite is about the steps" },
      });
      expect(report.failures, formatInvariantReport(report)).toEqual([]);
    });
  });

  it("make the suite fail when their record lets the emulator refuse each read", async () => {
    const half = (always: boolean): InvariantStep => ({
      name: "a half person joins",
      async run(world) {
        if (!always) await world.action("/actions/people");
        (world.clock.state.users as object[]).push({
          id: "5eed00000000000000000099",
          name: "Half",
        });
        await world.action("/actions/people");
      },
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const never = await check({ addon: reader, runs: 2, steps: [half(true)] });
    expect(never.failures).toEqual([]);
    expect(never.unanswered.map(({ operation }) => operation)).toEqual(["users.list"]);
    expect(never.ok).toBe(false);
    expect(formatInvariantReport(never)).toContain(
      "The twin refused every users.list of the add-on in 2 runs and answered none",
    );
    // One answer shows what the add-on does with it. The warning about the other request stays.
    const once = await check({ addon: reader, runs: 2, steps: [half(false)] });
    expect(once.refusals).toHaveLength(1);
    expect(once.ok, formatInvariantReport(once)).toBe(true);
    vi.restoreAllMocks();
  });

  it("change no entry of somebody who left", async () => {
    const report = await check({
      runs: 12,
      length: 30,
      steps: [
        ...timeEntrySteps,
        {
          name: "a member leaves",
          async run(world) {
            const member = world.people().find((id) => id !== world.clock.userId);
            if (member)
              await (world.clock as unknown as Acting).act("workspaces.updateUserStatus", {
                userId: member,
                status: "INACTIVE",
              });
          },
        },
      ],
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });
});

describe("the name of a deleted client", { timeout: 120_000 }, () => {
  const links = (fallback: "the ID" | "the stored name") =>
    defineAddon({
      ...base,
      store: "sqlite",
      components: (component) => ({
        side: component.sidebar({
          path: "/side",
          label: "Links",
          uses: ["clients.list"],
          async handler(ctx) {
            const names = new Map((await ctx.clockify.clients.list({})).map((c) => [c.id, c.name]));
            const { items } = await ctx.storage.list("links");
            const rows = items.map(
              ({ key, value }) =>
                `<li>${names.get(key) ?? (fallback === "the ID" ? key : String(value))}</li>`,
            );
            return new Response(`<ul>${rows.join("")}</ul>`, {
              headers: { "content-type": "text/html" },
            });
          },
        }),
      }),
      actions: (action) => ({
        keep: action({
          async handler(ctx) {
            const { id, name } = ctx.body as { id: string; name: string };
            await ctx.storage.put("links", id, name);
            return json({});
          },
        }),
      }),
    });
  const steps: InvariantStep[] = [
    {
      name: "an admin links a client and deletes it",
      async run(world: InvariantWorld) {
        const send = world.userFetch();
        const clients = `${world.clock.url}/workspaces/${world.workspaceId}/clients`;
        const request = (method: string, body?: object) => ({
          method,
          headers: { "content-type": "application/json" },
          ...(body && { body: JSON.stringify(body) }),
        });
        const name = `Client ${world.random.int(1e6)}`;
        const made = await send(clients, request("POST", { name }));
        const { id } = (await made.json()) as { id: string };
        await world.action("/actions/keep", { id, name });
        await send(`${clients}/${id}`, request("PUT", { name, archived: true }));
        expect((await send(`${clients}/${id}`, request("DELETE"))).status).toBe(200);
      },
    },
  ];

  it("must be on the page in place of its ID", async () => {
    const wrong = await check({ addon: links("the ID"), steps, runs: 1 });
    expect(wrong.failures.map(({ invariant }) => invariant)).toEqual([INVARIANT_NAMES]);
    expect(wrong.failures[0]!.message).toMatch(
      /^The page \/side shows the ID of the deleted client Client \d+\..* store the name beside the ID\.$/,
    );
    const right = await check({ addon: links("the stored name"), steps, runs: 1 });
    expect(right.ok, formatInvariantReport(right)).toBe(true);
    const said = await check({
      addon: links("the ID"),
      steps,
      runs: 1,
      showsIds: { "/side": "The list is for a developer." },
    });
    expect(said.ok, formatInvariantReport(said)).toBe(true);
  });
});
