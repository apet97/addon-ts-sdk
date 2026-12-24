import type { WebhookEventName } from "@apet97/clockify115-sdk/webhook-events";
import { describe, expect, it, vi } from "vitest";
import {
  action,
  defineAddon,
  job,
  json,
  redefineAddon,
  webhook,
  type AddonJobContext,
  type CompiledAddon,
  type DeliveryResult,
  type WithOutside,
} from "../src/define";
import {
  checkInvariants,
  defineInvariants,
  formatInvariantReport,
  INVARIANT_REFUSED_MESSAGE,
  outsideReceiver,
  seededRandom,
  type AddonInvariant,
  type InvariantWorld,
} from "../src/testing";
import { failingServices, SERVICE_FAULTS } from "../src/testing/messages";
import { failingWorld, worldWith } from "./bare-world";

const HOUR = 3_600_000;
const PEOPLE = ["ana", "ben", "cleo"];
const outside = {
  chat: {
    address: { url: "https://chat.example.com/api" },
    sends: ["a reminder for each person"],
  },
} as const;
type Context = WithOutside<AddonJobContext, typeof outside>;

/** An add-on whose hourly job is `run`. An action starts it once more. */
const hourlyJob = (run: (ctx: Context) => unknown) =>
  defineAddon({
    key: "reminders",
    name: "Reminders",
    baseUrl: "https://reminders.example",
    outside,
    delivery: { lostAnswer: "send-again" },
    jobs: { remind: job({ every: "hour", run: (ctx) => run(ctx as Context) }) },
    actions: (action) => ({
      again: action({ handler: async (ctx) => json(await ctx.jobs.start("remind")) }),
    }),
  });

type Send = (person: string) => Promise<DeliveryResult>;

/** An add-on whose job has a message for each person in each hour, and brings them with `remind`. */
const reminders = (remind: (send: Send, ctx: Context) => unknown) =>
  hourlyJob((ctx) => {
    const hour = Math.floor(ctx.now() / HOUR);
    return remind(
      (person) =>
        ctx.deliver("chat", { id: `${person}-${hour}`, to: "messages", body: { person, hour } }),
      ctx,
    );
  });

/** An add-on that has new messages every four hours, and brings each one in every hour until it is final. */
function keeping(note: (id: string, result: DeliveryResult) => void = () => undefined) {
  const open = new Set<string>();
  return hourlyJob(async (ctx) => {
    const hour = Math.floor(ctx.now() / HOUR);
    if (hour % 4 === 0) for (const person of PEOPLE) open.add(`${person}-${hour}`);
    for (const id of open) {
      const result = await ctx.deliver("chat", { id, to: "messages", body: { id } });
      note(id, result);
      if (result.status === "delivered" || result.status === "refused") open.delete(id);
    }
  });
}

const hourly = {
  name: "an hour passes",
  run: (world: InvariantWorld) => world.runSchedules(),
};
const suite = (invariants: readonly AddonInvariant[] = []) =>
  defineInvariants({ ...failingWorld, steps: [hourly], invariants, runs: 4, length: 6 });

const anyRule: AddonInvariant = {
  name: "the job may run",
  check: (world) => world.compared(1, "a run"),
};

const nobodyActs = {
  change: () => Promise.resolve(undefined),
  decide: () => Promise.resolve(undefined),
};

/** The add-on, which also hears of each entry that a person changes. */
const hearing = (addon: CompiledAddon, heard: () => void = () => undefined) =>
  redefineAddon(addon, {
    webhooks: {
      entries: webhook<WebhookEventName>({
        events: ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"],
        handler: heard,
      }),
    },
  });
/** A person changes an entry during the first message of each run. */
const changing = {
  ...worldWith(
    "the ordinary records of a workspace",
    "a person changes an entry while an outside service answers",
    "an outside service refuses the first of several messages",
  ),
  faultRate: 1,
};

/** The lines that checkInvariants writes. */
async function lines(run: () => Promise<unknown>) {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await run();
    return log.mock.calls.map(([line]) => String(line));
  } finally {
    log.mockRestore();
  }
}

describe("a refused message", { timeout: 120_000 }, () => {
  it.each([
    [
      "throws",
      reminders(async (send) => {
        for (const person of PEOPLE) {
          const result = await send(person);
          if (result.status === "refused") throw new Error(result.reason);
        }
      }),
    ],
    [
      "returns",
      reminders(async (send) => {
        for (const person of PEOPLE) if ((await send(person)).status === "refused") return;
      }),
    ],
  ])("fails an add-on whose job %s at it, with the job and the message", async (_how, addon) => {
    // Without the faults that a seed draws, only the harness's own second run refuses a message.
    const options = { addon, ...suite(), faultRate: 0 };
    const report = await checkInvariants(options);
    const [failure] = report.failures;
    expect(failure!.invariant).toBe(INVARIANT_REFUSED_MESSAGE);
    expect(failure!.message).toMatch(
      /^When chat refused the message "ana-\d+" of the job remind with HTTP 422, the job did not send 2 of the 2 other messages that it had for chat\. Note the result of each message, and go on with the next one\.$/,
    );
    expect(failure).toMatchObject({ phase: "step", step: 0, needs: [] });
    const again = await checkInvariants({ ...options, seed: failure!.seed, runs: 1 });
    expect(again.failures).toEqual(report.failures);
  });

  it.each([
    ["at once", true],
    ["after the other messages", false],
  ])(
    "judges the messages when a step complains about a job that fails %s",
    async (_when, atOnce) => {
      const addon = reminders(async (send) => {
        let refused = false;
        for (const person of PEOPLE) {
          const { status } = await send(person);
          refused ||= status === "refused";
          if (refused && atOnce) break;
        }
        if (refused) throw new Error("A message was refused.");
      });
      const strict = {
        name: "the job must succeed",
        async run(world: InvariantWorld) {
          for (const { job: name, status } of await world.runSchedules())
            if (status !== "succeeded") throw new Error(`${name} ${status}`);
        },
      };
      const report = await checkInvariants({ addon, ...suite(), steps: [strict], faultRate: 0 });
      expect(report.failures.map(({ invariant }) => invariant)).toEqual(
        atOnce ? [INVARIANT_REFUSED_MESSAGE] : [],
      );
    },
  );

  it("passes an add-on whose job goes on, and the output says so", async () => {
    const addon = reminders(async (send) => {
      const results = [];
      for (const person of PEOPLE) results.push(await send(person));
      return results;
    });
    const written = await lines(async () => {
      const report = await checkInvariants({ addon, ...suite() });
      expect(report.ok, formatInvariantReport(report)).toBe(true);
    });
    expect(written).toEqual([
      "checkInvariants: the job remind went on to its other messages when chat refused one.",
    ]);
  });

  /**
   * An add-on with six messages for two runs that follow each other at once. `split` says how many the first of them
   * takes in the n-th world. When a message is refused, the job calls `stop`, and goes on when that does nothing.
   */
  const twoRuns = (split: (world: number) => number, stop: (result: DeliveryResult) => void) => {
    let worlds = 0;
    let open: string[] = [];
    let runs = 0;
    /** The number of runs in each world. */
    const ran: number[] = [];
    const addon = hourlyJob(async (ctx) => {
      const most = runs++ % 2 ? open.length : split(worlds);
      for (const id of open.slice(0, most)) {
        const result = await ctx.deliver("chat", { id, to: "messages", body: { id } });
        if (result.status === "refused") stop(result);
        open = open.filter((other) => other !== id);
      }
    });
    const options = {
      addon,
      ...suite(),
      setup() {
        worlds++;
        runs = 0;
      },
      steps: [
        {
          name: "two events come at the same time",
          async run(world: InvariantWorld) {
            open = Array.from({ length: 6 }, (_, index) => `message-${index}`);
            await world.runSchedules();
            const started = await world.action("/actions/again");
            await world.finished(((await started.json()) as { subjectId: string }).subjectId);
            ran.push(runs);
          },
        },
      ],
      runs: 1,
      length: 1,
      faultRate: 0,
    };
    return { options, ran };
  };

  it.each([
    ["one run took them all, and then two shared them", [6, 3]],
    ["two runs shared them, and then one took them all", [3, 6]],
    // A run with one message shows nothing, so the world comes once more.
    ["the two runs shared them in another way", [4, 1, 2]],
  ])("passes a job that goes on when %s", async (_how, split) => {
    const { options, ran } = twoRuns(
      (world) => split[world - 1]!,
      () => undefined,
    );
    const written = await lines(async () => {
      const report = await checkInvariants(options);
      expect(report.ok, formatInvariantReport(report)).toBe(true);
    });
    expect(ran).toEqual(split.map(() => 2));
    expect(written).toEqual([
      "checkInvariants: the job remind went on to its other messages when chat refused one.",
    ]);
  });

  it.each([[[6, 6]], [[6, 3]], [[3, 6]], [[3, 3]]])(
    "fails a job that stops at it, also with another run beside it (%j)",
    async (split) => {
      const { options, ran } = twoRuns(
        (world) => split[world - 1] ?? 6,
        ({ status }) => {
          throw new Error(`The message is ${status}.`);
        },
      );
      const [failure] = (await checkInvariants(options)).failures;
      expect(failure).toMatchObject({
        invariant: INVARIANT_REFUSED_MESSAGE,
        message: expect.stringContaining("did not send 5 of the 5 other messages"),
      });
      expect(ran.slice(0, 2)).toEqual([2, 2]);
    },
  );

  it("fails a job that stops at it when the run beside it takes the other messages each time", async () => {
    let queue: string[] = [];
    const addon = hourlyJob(async (ctx) => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        const { status } = await ctx.deliver("chat", { id, to: "messages", body: { id } });
        if (status === "refused") return;
      }
    });
    const twice = {
      name: "two events come at the same time",
      async run(world: InvariantWorld) {
        queue = ["message-0", "message-1", "message-2"];
        await world.runSchedules();
        const started = await world.action("/actions/again");
        await world.finished(((await started.json()) as { subjectId: string }).subjectId);
      },
    };
    const report = await checkInvariants({
      addon,
      ...suite(),
      steps: [twice],
      runs: 1,
      length: 1,
      faultRate: 0,
    });
    expect(report.failures).toMatchObject([
      {
        invariant: INVARIANT_REFUSED_MESSAGE,
        message: expect.stringMatching(
          /"message-0" of the job remind with HTTP 422, the job ended, and only another run at the same time sent its other messages for chat\./,
        ),
      },
    ]);
  });

  describe("with two runs at the same time", () => {
    /** Each run takes the next open message from a queue in the storage. */
    const check = async (count: number, stops: boolean) => {
      const addon = hourlyJob(async (ctx) => {
        for (;;) {
          const { items } = await ctx.storage.list<{ state: string }>("queue");
          const next = items.find(({ value }) => value.state === "open");
          if (!next) return;
          const note = (state: string, expectedRevision?: number) =>
            ctx.storage.put("queue", next.key, { state }, { expectedRevision });
          if (!(await note("taken", next.revision)).ok) continue;
          const message = { id: next.key, to: "messages", body: {} };
          const { status } = await ctx.deliver("chat", message);
          // The other run takes a message meanwhile.
          if (status === "refused") await ctx.sleep(1_000);
          await note(status);
          if (stops && status === "refused") return;
        }
      });
      const twice = {
        name: "two events come at the same time",
        async run(world: InvariantWorld) {
          await world.action("/actions/fill", { count });
          const starts = [world.action("/actions/again"), world.action("/actions/again")];
          for (const started of await Promise.all(starts))
            await world.finished(((await started.json()) as { subjectId: string }).subjectId);
        },
      };
      return checkInvariants({
        addon: redefineAddon(addon, {
          actions: {
            ...addon.definition.actions,
            fill: action({
              body: { count: "integer" },
              async handler(ctx) {
                for (let index = 0; index < ctx.body.count; index++)
                  await ctx.storage.put("queue", `message-${index}`, { state: "open" });
                return json({});
              },
            }),
          },
        }),
        ...suite(),
        steps: [twice],
        runs: 3,
        length: 1,
        faultRate: 0,
      });
    };

    it.each([3, 5])(
      "passes a job that goes on, although the other run is quicker each time (%i messages)",
      async (count) => {
        const report = await check(count, false);
        expect(report.ok, formatInvariantReport(report)).toBe(true);
      },
    );

    it.each([3, 5])("fails a job that stops at a refused message (%i messages)", async (count) => {
      expect((await check(count, true)).failures).toMatchObject([
        { invariant: INVARIANT_REFUSED_MESSAGE },
      ]);
    });
  });

  it("fails a job that leaves its other messages to the run an hour later", async () => {
    let open: string[] = [];
    const addon = hourlyJob(async (ctx) => {
      for (const id of [...open]) {
        open = open.filter((other) => other !== id);
        const { status } = await ctx.deliver("chat", { id, to: "messages", body: { id } });
        if (status === "refused") return;
      }
    });
    const hours = {
      name: "messages come, and two hours pass",
      async run(world: InvariantWorld) {
        open = [...PEOPLE];
        await world.runSchedules();
        await world.runSchedules();
      },
    };
    const report = await checkInvariants({
      addon,
      ...suite(),
      steps: [hours],
      runs: 1,
      length: 1,
      faultRate: 0,
    });
    expect(report.failures).toMatchObject([
      {
        invariant: INVARIANT_REFUSED_MESSAGE,
        message: expect.stringContaining("did not send 2 of the 2 other messages"),
      },
    ]);
  });

  it("fails a suite in which no job sends anything, and takes a reason for it", async () => {
    // The job compares the day with a word that no day has, so it never sends.
    const addon = hourlyJob(async (ctx) => {
      const day = new Date(ctx.now()).toLocaleDateString("en-US", { weekday: "long" });
      if (day !== "monday") return;
      await ctx.deliver("chat", { id: day, to: "messages", body: { day } });
    });
    const report = await checkInvariants({ addon, ...suite([anyRule]) });
    expect(report).toMatchObject({ ok: false, failures: [], untried: ["outside.chat request"] });
    expect(formatInvariantReport(report)).toContain(
      "No run sent anything to outside.chat in 4 runs, so a job that never sends would pass too.",
    );
    const untriedWrites = { "outside.chat request": "The rules of this suite are about pages" };
    expect((await checkInvariants({ addon, ...suite([anyRule]), untriedWrites })).ok).toBe(true);
    // The job still never sends when something else calls the same service.
    const connects = await checkInvariants({
      addon: redefineAddon(addon, {
        actions: {
          connect: action({
            async handler(ctx) {
              const { chat } = (ctx as unknown as Context).outside;
              await chat.fetch("/members");
              return json({ ok: (await chat.fetch("/auth.test", { method: "POST" })).ok });
            },
          }),
        },
      }),
      ...suite([anyRule]),
      setup: async (world) => void (await world.action("/actions/connect")),
    });
    expect(connects).toMatchObject({ ok: false, failures: [], untried: ["outside.chat request"] });
    // Beside a job that sends, a request of an action is what another service gets.
    const two = defineAddon({
      ...reminders((send) => send("ana")).definition,
      outside: {
        ...outside,
        crm: { address: { url: "https://crm.example.com/api" }, sends: ["a contact"] },
      },
      actions: {
        contact: action({
          async handler(ctx) {
            const services = ctx.outside as Record<string, { fetch: typeof fetch }>;
            return json({ ok: (await services.crm!.fetch("/", { method: "POST" })).ok });
          },
        }),
      },
    });
    const both = await checkInvariants({
      addon: two,
      ...suite([anyRule]),
      setup: async (world) => void (await world.action("/actions/contact")),
    });
    expect(both.ok, formatInvariantReport(both)).toBe(true);
    // Whoever says why no job sends needs no reason for the service that got its request. A connection test makes the
    // reason neither wrong nor needless.
    const excused = await checkInvariants({
      addon: redefineAddon(two, {
        jobs: addon.definition.jobs,
        actions: {
          contact: action({
            async handler(ctx) {
              const { chat, crm } = ctx.outside as Record<string, { fetch: typeof fetch }>;
              await chat!.fetch("/auth.test", { method: "POST" });
              return json({ ok: (await crm!.fetch("/", { method: "POST" })).ok });
            },
          }),
        },
      }),
      ...suite([anyRule]),
      setup: async (world) => void (await world.action("/actions/contact")),
      untriedWrites,
    });
    expect(excused.ok, formatInvariantReport(excused)).toBe(true);
    // The generated suite of the projections has no rule about messages.
    expect((await checkInvariants({ addon, ...suite() })).ok).toBe(true);
  });

  it("asks for no message of a suite whose own receiver takes them", async () => {
    const addon = reminders((send) => send("ana"));
    const own = await outsideReceiver(addon.definition.outside);
    try {
      const report = await checkInvariants({
        addon,
        ...suite([anyRule]),
        env: { variables: own.variables },
      });
      expect(report).toMatchObject({ ok: true, untried: [] });
      expect(own.calls.length).toBeGreaterThan(0);
    } finally {
      await own.close();
    }
  });

  it("says that a job never had two messages in one run", async () => {
    const addon = reminders((send) => send("ana"));
    expect(await lines(() => checkInvariants({ addon, ...suite() }))).toEqual([
      "checkInvariants: the job remind never had two messages for chat in one run.",
    ]);
  });

  it("does not say so of a job that failed at its first message", async () => {
    const addon = reminders(async (send) => {
      await send("ana");
      throw new Error("The job has a mistake.");
    });
    expect(await lines(() => checkInvariants({ addon, ...suite() }))).toEqual([]);
  });

  it("does not measure a job by a run that got more messages from a person's change", async () => {
    // One message in each hour, and one for each change. The job also sends what comes while it sends.
    const open: string[] = [];
    let sent = 0;
    let most = 0;
    const addon = hearing(
      hourlyJob(async (ctx) => {
        open.push("an hour");
        for (const _message of open)
          await ctx.deliver("chat", { id: `message-${sent++}`, to: "messages", body: {} });
        most = Math.max(most, open.length);
        open.length = 0;
      }),
      () => void open.push("a change"),
    );
    const report = await checkInvariants({ addon, ...suite(), ...changing });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(most).toBe(2);
  });

  it("does not judge a run that a crash cut off", async () => {
    let refused = () => {};
    const addon = reminders(async (send, ctx) => {
      for (const person of PEOPLE) {
        if ((await send(person)).status === "refused") refused();
        await ctx.sleep(1_000);
      }
    });
    const crash = {
      name: "the process dies when a message is refused",
      async run(world: InvariantWorld) {
        const died = new Promise<void>((done) => (refused = done));
        await Promise.race([world.runSchedules(), died]);
        await world.restart({ crash: true });
      },
    };
    const written = await lines(async () => {
      const report = await checkInvariants({
        addon,
        ...suite(),
        steps: [crash],
        runs: 1,
        length: 1,
        faultRate: 0,
      });
      expect(report.ok, formatInvariantReport(report)).toBe(true);
    });
    expect(written).toEqual([]);
  });
});

describe("the outside services of a run", { timeout: 120_000 }, () => {
  it("refuse, fail, ask to wait and lose answers, and take everything at the end", async () => {
    const results = new Map<string, DeliveryResult[]>();
    const reasons = new Set<string>();
    const waiting: string[] = [];
    const report = await checkInvariants({
      addon: keeping((id, result) => results.set(id, [...(results.get(id) ?? []), result])),
      ...suite(),
      setup: () => results.clear(),
      async settle(world) {
        for (let hour = 0; hour < 24; hour++) await world.runSchedules();
        for (const [id, all] of results) {
          for (const result of all) if ("reason" in result) reasons.add(result.reason);
          const { status } = all.at(-1)!;
          if (status !== "delivered" && status !== "refused") waiting.push(`${id} ${status}`);
        }
      },
      runs: 8,
      length: 12,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(
      [...reasons].filter((reason) => /^The receiver (answered|did)/.test(reason)).sort(),
    ).toEqual([
      "The receiver answered HTTP 422.",
      "The receiver answered HTTP 429.",
      "The receiver answered HTTP 503.",
      "The receiver did not answer.",
    ]);
    expect(waiting).toEqual([]);
    for (const { name } of SERVICE_FAULTS)
      // This add-on reads no entries and no requests that a person could change.
      if (!name.endsWith("while an outside service answers"))
        expect(report.faults[name], name).toBeGreaterThan(0);
    // Once more for each seed.
    expect(report.faults["an outside service refuses the first of several messages"]).toBe(8);
  });

  it("do not fail in a way that the suite leaves out, and the report says why", async () => {
    const statuses: string[] = [];
    const reason = "The chat takes each message, or it is down";
    const report = await checkInvariants({
      addon: keeping((_id, { status }) => statuses.push(status)),
      ...suite(),
      defaults: {
        ...failingWorld.defaults,
        "an outside service refuses a message": { leaveOut: reason },
        "an outside service refuses the first of several messages": { leaveOut: reason },
      },
      runs: 8,
      length: 12,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(statuses).toContain("waiting");
    expect(statuses).not.toContain("refused");
    expect(report.leftOut).toContainEqual({
      name: "an outside service refuses the first of several messages",
      reason,
    });
    expect(report.faults).not.toHaveProperty("an outside service refuses a message");
  });

  it("take everything before the settled rules of a default step, and fail again after it", async () => {
    /** What each run of the job got, and the number of runs before each check of the rule. */
    const runs: string[] = [];
    const checks: number[] = [];
    const report = await checkInvariants({
      addon: hourlyJob(async (ctx) => {
        const id = `a-${ctx.now()}`;
        runs.push((await ctx.deliver("chat", { id, to: "messages", body: {} })).status);
      }),
      ...suite(),
      ...worldWith("a week passes", "an outside service refuses a message"),
      settled: [
        {
          name: "the services work",
          check(world) {
            checks.push(runs.length);
            world.compared(1, "a run of the job");
            return runs.at(-1) === "delivered" || `The last message is ${runs.at(-1)}.`;
          },
        },
      ],
      runs: 1,
      length: 6,
      faultRate: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    // One check for each of the three default steps, and two at the end: the first one asks whether the job has to run.
    expect(checks).toHaveLength(5);
    expect(checks[4], "the rule holds, so the job does not run again").toBe(checks[3]);
    expect(runs.slice(checks[0], checks.at(-1))).toContain("refused");
  });

  it("ask the suite's own answer for each message that they take, also when they lose the answer", async () => {
    /** How often each message of a run was taken. */
    const runs: Map<string, number>[] = [];
    const marks = new Set<string>();
    const report = await checkInvariants({
      addon: keeping(),
      ...suite(),
      setup(world) {
        const taken = new Map<string, number>();
        runs.push(taken);
        world.outside.answer = ({ headers }) => {
          for (const name of headers.keys()) if (name.startsWith("x-")) marks.add(name);
          const id = headers.get("idempotency-key")!;
          taken.set(id, (taken.get(id) ?? 0) + 1);
          return 201;
        };
      },
      runs: 8,
      length: 12,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    // A message whose answer got lost comes again.
    expect(new Set(runs.flatMap((taken) => [...taken.values()]))).toEqual(new Set([1, 2]));
    expect([...marks]).toEqual([]);
  });

  it("answer late, and meanwhile a person changes the entry that the message names", async () => {
    let world: InvariantWorld;
    interface Entry {
      readonly id: string;
      readonly userId: string;
      readonly timeInterval: { readonly end?: string | null };
    }
    const report = await checkInvariants({
      addon: hearing(
        hourlyJob(async (ctx) => {
          // The harness changes only the entries that it made.
          const { state, userId } = world.clock;
          const mine = (state.entries as Entry[]).filter(
            (entry) =>
              world.everyday(entry.id) && entry.userId === userId && entry.timeInterval.end,
          );
          for (const { id } of mine.slice(-1))
            await ctx.deliver("chat", { id: `${id}-${ctx.now()}`, to: "messages", body: { id } });
        }),
      ),
      ...suite(),
      ...changing,
      setup: (now) => void (world = now),
      settled: [{ name: "the end, for its trace", check: () => "Look at the trace." }],
    });
    const changes = report.failures[0]!.trace.flatMap((line) => {
      const found = /meanwhile \w+ (?:halves|deletes) (\w+): the message "(\w+)-/.exec(line);
      return found ? [{ changed: found[1], named: found[2] }] : [];
    });
    expect(changes.length).toBeGreaterThan(0);
    for (const { changed, named } of changes) expect(changed).toBe(named);
  });

  it("give the answers that a step scripts before their own", async () => {
    const statuses: string[] = [];
    const scripted = {
      name: "the next answers are scripted",
      async run(world: InvariantWorld) {
        world.outside.answerNext(503, 200, "drop");
        await world.runSchedules();
      },
    };
    const report = await checkInvariants({
      addon: reminders(async (send) => {
        for (const person of PEOPLE) statuses.push((await send(person)).status);
      }),
      ...suite(),
      steps: [scripted],
      runs: 1,
      length: 1,
      faultRate: 1,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(statuses).toEqual([
      ...["waiting", "delivered", "waiting"],
      // The same run again, with the first message refused.
      ...["refused", "delivered", "waiting"],
    ]);
  });

  it("hit one message in each run of a job, whatever another run does at the same time", async () => {
    /** The answers to four messages in each of `runs`, one message of each run after the other. */
    const answers = async (...runs: number[]) => {
      const lines: string[] = [];
      const services = failingServices(
        SERVICE_FAULTS,
        seededRandom,
        0.5,
        (_name, line) => lines.push(line),
        nobodyActs,
      );
      const given: Record<number, unknown[]> = Object.fromEntries(runs.map((run) => [run, []]));
      for (const id of ["a", "b", "c", "d"])
        for (const run of runs)
          given[run]!.push(
            await services.answer(
              { job: "remind", run, service: `chat${run}`, id: `${run}${id}`, sent: true },
              async () => 200,
              "{}",
            ),
          );
      return { given, lines };
    };
    const all = await answers(...Array(20).keys());
    for (let run = 0; run < 20; run++) {
      expect((await answers(run)).given[run]).toEqual(all.given[run]);
      expect(all.lines.filter((line) => line.startsWith(`chat${run} `)).length).toBeLessThan(2);
    }
    expect(all.lines.length).toBeGreaterThan(10);
  });

  it("are down for one message or for up to three", async () => {
    const outages = new Set<number>();
    for (let seed = 0; seed < 60; seed++) {
      const services = failingServices(
        SERVICE_FAULTS.filter(({ name }) => name === "an outside service is down"),
        () => seededRandom(seed),
        1,
        () => undefined,
        nobodyActs,
      );
      const answers = [];
      for (const id of ["a", "b", "c", "d"])
        answers.push(
          await services.answer(
            { job: "remind", run: 0, service: "chat", id, sent: true },
            async () => 200,
            "{}",
          ),
        );
      const down = answers.filter((answer) => answer === 503).length;
      if (down) outages.add(down);
    }
    expect(outages).toEqual(new Set([1, 2, 3]));
  });

  it("take everything when the suite wants no faults", async () => {
    const statuses: string[] = [];
    const report = await checkInvariants({
      addon: keeping((_id, { status }) => statuses.push(status)),
      ...suite(),
      runs: 1,
      length: 12,
      faultRate: 0,
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    // The one refusal belongs to the harness's second run.
    expect(statuses.filter((status) => status !== "delivered")).toEqual(["refused"]);
  });
});
