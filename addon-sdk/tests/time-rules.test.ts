import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { BadRequestError, NotFoundError, RateLimitError } from "@apet97/clockify115-sdk/errors";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createClockifyAesGcmTokenCodec } from "../src/clockify/clockify-installation-store";
import { BridgeGuardError } from "../src/clockify115";
import {
  component,
  dayWindow,
  defineAddon,
  entryMilliseconds,
  hoursToMilliseconds,
  json,
  listAll,
  stopTimer,
  timeEntriesIn,
  view,
  viewerCalendar,
  workedDays,
  workShifts,
  writeOnce,
} from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { openTwin } from "../src/testing";

const HOUR = 3_600_000;
const span = (start: string, end: string | null) => ({ timeInterval: { start, end } });
/** Clockify's own refusal, answered before the write is applied. */
const refused = () =>
  new RateLimitError({
    statusCode: 429,
    body: { message: "Too many requests", code: 429 },
    rawResponse: new Response(null, { headers: { "Retry-After": "0" } }),
  });
const hours = (days: Map<string, number>) =>
  Object.fromEntries([...days].map(([day, worked]) => [day, worked / HOUR]));

describe("a limit in hours", () => {
  it("is a whole number of milliseconds, so an entry of exactly the limit is not longer", () => {
    const start = Date.parse("2026-01-12T08:00:00Z");
    let drifts = 0;
    for (let minutes = 6; minutes <= 24 * 60; minutes += 6) {
      const limit = minutes / 60;
      const written = Number(limit.toFixed(1));
      const entry = span(
        new Date(start).toISOString(),
        new Date(start + minutes * 60_000).toISOString(),
      );
      expect(hoursToMilliseconds(written)).toBe(entryMilliseconds(entry));
      if (written * HOUR !== entryMilliseconds(entry)) drifts++;
    }
    // The plain product misses for some of these limits: the mistake is real.
    expect(drifts).toBeGreaterThan(0);
    expect(8.2 * HOUR).toBeLessThan(hoursToMilliseconds(8.2));
  });
});

describe("work over midnight", () => {
  it("splits a night shift at local midnight, in the zone of the person", () => {
    // 22:00 to 06:00 in Belgrade (UTC+1).
    const night = [span("2026-01-12T21:00:00Z", "2026-01-13T05:00:00Z")];
    expect(hours(workedDays(night, "Europe/Belgrade"))).toEqual({
      "2026-01-12": 2,
      "2026-01-13": 6,
    });
    expect(hours(workedDays(night, "America/New_York"))).toEqual({ "2026-01-12": 8 });
  });

  it("counts the hours that passed on the nights of a clock change", () => {
    // 22:00 to 06:00 in New York: the clocks go forward on 8 March and back on 1 November 2026.
    const forward = [span("2026-03-08T03:00:00Z", "2026-03-08T10:00:00Z")];
    const back = [span("2026-11-01T02:00:00Z", "2026-11-01T11:00:00Z")];
    expect(hours(workedDays(forward, "America/New_York"))).toEqual({
      "2026-03-07": 2,
      "2026-03-08": 5,
    });
    expect(hours(workedDays(back, "America/New_York"))).toEqual({
      "2026-10-31": 2,
      "2026-11-01": 7,
    });
  });

  it("splits an entry over several days, over a day that a zone skipped and at a skipped midnight", () => {
    const long = [span("2026-01-12T12:00:00Z", "2026-01-15T12:00:00Z")];
    expect(hours(workedDays(long, "UTC"))).toEqual({
      "2026-01-12": 12,
      "2026-01-13": 24,
      "2026-01-14": 24,
      "2026-01-15": 12,
    });
    // Samoa had no 30 December 2011. In Santiago, 3 September 2023 started at 01:00.
    const samoa = workedDays(
      [span("2011-12-30T08:00:00Z", "2011-12-30T12:00:00Z")],
      "Pacific/Apia",
    );
    expect(hours(samoa)).toEqual({ "2011-12-29": 2, "2011-12-31": 2 });
    const santiago = workedDays(
      [span("2023-09-03T03:00:00Z", "2023-09-03T05:00:00Z")],
      "America/Santiago",
    );
    expect(hours(santiago)).toEqual({ "2023-09-02": 1, "2023-09-03": 1 });
  });

  it("counts overlapping time once, joins touching entries, and leaves out a running timer", () => {
    const entries = [
      span("2026-01-12T12:00:00Z", "2026-01-12T13:00:00Z"),
      span("2026-01-12T08:00:00Z", "2026-01-12T10:00:00Z"),
      span("2026-01-12T09:00:00Z", "2026-01-12T12:00:00Z"),
      span("2026-01-12T09:15:00Z", "2026-01-12T09:30:00Z"),
      span("2026-01-12T14:00:00Z", null),
    ];
    expect(hours(workedDays(entries, "UTC"))).toEqual({ "2026-01-12": 5 });
    expect(workShifts(entries, { longestPause: 0 })).toEqual([
      {
        start: "2026-01-12T08:00:00.000Z",
        end: "2026-01-12T13:00:00.000Z",
        worked: 5 * HOUR,
        restBefore: undefined,
      },
    ]);
  });
});

describe("the rest between two shifts", () => {
  it("keeps a pause in the shift and measures the rest from its end", () => {
    const shifts = workShifts(
      [
        span("2026-01-12T21:00:00Z", "2026-01-13T01:00:00Z"),
        span("2026-01-13T01:30:00Z", "2026-01-13T05:00:00Z"),
        // 7 hours later: a short rest, not a pause of the same shift.
        span("2026-01-13T12:00:00Z", "2026-01-13T16:00:00Z"),
      ],
      { longestPause: 4 },
    );
    expect(shifts.map(({ worked, restBefore }) => [worked / HOUR, restBefore])).toEqual([
      [7.5, undefined],
      [4, 7 * HOUR],
    ]);
  });

  it("takes a pause of exactly the limit, also a decimal one, as a pause", () => {
    const after = (ms: number) =>
      workShifts(
        [
          span("2026-01-12T08:00:00Z", "2026-01-12T09:00:00Z"),
          span(
            new Date(Date.parse("2026-01-12T09:00:00Z") + ms).toISOString(),
            "2026-01-13T00:00:00Z",
          ),
        ],
        { longestPause: 1.1 },
      ).length;
    expect(after(66 * 60_000)).toBe(1);
    expect(after(66 * 60_000 + 1000)).toBe(2);
  });

  it("refuses a pause that is not a number of hours", () => {
    expect(() => workShifts([], { longestPause: Number.NaN })).toThrow(RangeError);
    expect(() => workShifts([], { longestPause: -1 })).toThrow(RangeError);
  });
});

describe("the types of entries", () => {
  it("reads only the types that the caller names", async () => {
    const types = ["REGULAR", "BREAK", "HOLIDAY", "TIME_OFF", undefined];
    const entries = types.map((type, index) => ({
      id: `e${index}`,
      ...(type && { type }),
      ...span(`2026-01-12T0${index}:00:00Z`, `2026-01-12T0${index}:30:00Z`),
    }));
    const clockify = {
      timeEntries: {
        listForUser: ({ page }: { page: number }) => Promise.resolve(page === 1 ? entries : []),
      },
    };
    const window = { start: "2026-01-12T00:00:00Z", end: "2026-01-13T00:00:00Z" };
    const read = async (wanted: Parameters<typeof timeEntriesIn>[2]["types"]) => {
      const found = [];
      for await (const entry of timeEntriesIn(clockify as never, window, {
        userId: "u1",
        types: wanted,
      }))
        found.push((entry as { id: string }).id);
      return found;
    };
    // An entry without a type is a usual one.
    expect(await read(["REGULAR"])).toEqual(["e0", "e4"]);
    expect(await read(["REGULAR", "BREAK"])).toEqual(["e0", "e1", "e4"]);
    expect(await read("all")).toEqual(["e0", "e1", "e2", "e3", "e4"]);
  });
});

describe("a write that waits", () => {
  it("reads the record again before each send, so a person's edit in the wait stays", async () => {
    let record = { id: "e1", description: "before", billable: false };
    const sent: string[] = [];
    const result = await writeOnce(
      async (current) => {
        sent.push(current.description);
        if (sent.length === 1) {
          record = { ...record, description: "edited in the wait" };
          throw refused();
        }
        return (record = { ...current, billable: true });
      },
      { read: async () => (record.billable ? undefined : record) },
    );
    expect(sent).toEqual(["before", "edited in the wait"]);
    expect(result).toMatchObject({
      status: "applied",
      value: { description: "edited in the wait" },
    });
  });

  it("sends nothing more when the record no longer needs the write", async () => {
    let needed = true;
    const write = vi.fn(async () => {
      needed = false;
      throw refused();
    });
    const read = async () => (needed ? { id: "e1" } : undefined);
    expect(await writeOnce(write, { read })).toEqual({ status: "not-needed" });
    expect(write).toHaveBeenCalledOnce();
    expect(await writeOnce(write, { read })).toEqual({ status: "not-needed" });
    expect(write).toHaveBeenCalledOnce();
  });

  it("checks the fence before it reads again, and a failed read ends the write", async () => {
    const order: string[] = [];
    // The type of a job's ctx.fence.
    const fence = async () => {
      order.push("fence");
      return { ok: true } as const;
    };
    const gone = new Error("The record is gone.");
    const write = vi.fn(() => Promise.reject(refused()));
    const pending = writeOnce(write, {
      beforeResend: fence,
      read: async () => {
        order.push("read");
        if (order.length > 1) throw gone;
        return { id: "e1" };
      },
    });
    await expect(pending).rejects.toBe(gone);
    expect(order).toEqual(["read", "fence", "read"]);
    expect(write).toHaveBeenCalledOnce();
  });
});

describe("the calendar of the viewer", () => {
  const clockify = (settings: object | null) => ({
    users: { getCurrentUser: () => Promise.resolve({ id: "u1", settings }) },
  });
  const failing = (error: Error) => ({ users: { getCurrentUser: () => Promise.reject(error) } });
  const profile = { timeZone: "Europe/Belgrade", weekStart: "SUNDAY" };
  const usual = { timeZone: "UTC", weekStart: "MONDAY" };

  it("takes the zone from the token, or from the profile when the token names none", async () => {
    expect(await viewerCalendar(clockify(profile), { timezone: "Asia/Tokyo" })).toStrictEqual({
      timeZone: "Asia/Tokyo",
      weekStart: "SUNDAY",
    });
    expect(await viewerCalendar(clockify(profile), {})).toStrictEqual(profile);
    expect(await viewerCalendar(clockify(null), {})).toStrictEqual(usual);
  });

  it("throws when Clockify does not give the profile, also with a zone in the token", async () => {
    const lost = new Error("Clockify request failed (HTTP 500).");
    await expect(viewerCalendar(failing(lost), {})).rejects.toBe(lost);
    await expect(viewerCalendar(failing(lost), { timezone: "Asia/Tokyo" })).rejects.toBe(lost);
  });

  it("guesses only for a page that asks for it, and says so", async () => {
    const lost = failing(new Error("Clockify request failed (HTTP 500)."));
    const guess = { assumeUtc: true } as const;
    expect(await viewerCalendar(lost, {}, guess)).toStrictEqual({ ...usual, assumed: true });
    expect(await viewerCalendar(lost, { timezone: "Asia/Tokyo" }, guess)).toStrictEqual({
      timeZone: "Asia/Tokyo",
      weekStart: "MONDAY",
      assumed: true,
    });
    expect(await viewerCalendar(clockify(null), {}, guess)).toStrictEqual({
      ...usual,
      assumed: true,
    });
    expect(await viewerCalendar(clockify(profile), {}, guess)).toStrictEqual({
      ...profile,
      assumed: false,
    });
  });

  it("does not hide a call that the handler did not declare", async () => {
    const undeclared = new BridgeGuardError("Declare this Clockify operation.");
    await expect(viewerCalendar(failing(undeclared), {}, { assumeUtc: true })).rejects.toBe(
      undeclared,
    );
  });

  it("writes nothing for the viewer's day while Clockify does not give the profile", async () => {
    let status = 500;
    const addon = defineAddon({
      key: "lunch",
      name: "Lunch",
      baseUrl: "https://lunch.example",
      store: "memory",
      components: {
        day: component.sidebar({
          uses: ["users.getCurrentUser"],
          handler: async (ctx) => (await viewerCalendar(ctx.clockify, ctx.claims)).timeZone,
        }),
      },
      actions: (action) => ({
        lunch: action({
          uses: ["users.getCurrentUser", "timeEntries.create"],
          async handler(ctx) {
            const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
            const { start } = dayWindow("2026-11-02", "2026-11-02", timeZone);
            const noon = Date.parse(start) + 12 * 3_600_000;
            await ctx.clockify.timeEntries.create({
              start: new Date(noon).toISOString(),
              end: new Date(noon + 3_600_000).toISOString(),
              description: "Lunch",
            });
            return json({ timeZone });
          },
        }),
      }),
    });
    const twin = await openTwin({
      addon,
      emulate: emulateAddon,
      emulator: { now: "2026-11-02T08:00:00.000Z", timeZone: "Asia/Tokyo" },
      transport: (request, next) =>
        status !== 200 && new URL(request.url).pathname.endsWith("/user")
          ? Promise.resolve(Response.json({ message: "Unknown failure" }, { status }))
          : next(request),
    });
    onTestFinished(() => twin.close());
    const lunches = () =>
      twin.clock.state.entries.filter(({ description }) => description === "Lunch");
    const act = () => twin.call("/actions/lunch", { method: "POST" });
    for (status of [500, 429]) {
      expect((await act()).status).toBe(503);
      expect((await twin.call("/components/day")).status).toBe(503);
      expect(lunches()).toEqual([]);
    }
    status = 200;
    expect(await act()).toMatchObject({ status: 200, body: { timeZone: "Asia/Tokyo" } });
    expect(lunches()).toMatchObject([{ timeInterval: { start: "2026-11-02T03:00:00Z" } }]);
  });
});

describe("stopping a timer", () => {
  type Entry = {
    id: string;
    userId: string;
    timeInterval: { start: string; end: string | null };
  };
  const old = { id: "old", userId: "u1", ...span("2026-01-12T08:00:00Z", null) } as Entry;
  const end = Date.parse("2026-01-12T20:00:00Z");
  const noTimer = () =>
    new NotFoundError({
      message: "Currently running time entry doesn't exist on workspace w1 for user u1.",
      code: 404,
    });
  /** One person's entries. Clockify's stop ends whichever timer runs, and answers 404 without one. */
  function person(entries: Entry[], before: (send: number) => void = () => {}) {
    let sends = 0;
    return {
      entries,
      sends: () => sends,
      timeEntries: {
        listForUser: async (request: { "in-progress"?: boolean }) =>
          entries.filter((entry) => !request["in-progress"] || !entry.timeInterval.end),
        updateForUser: async (request: { end: string }) => {
          before(++sends);
          const running = entries.find((entry) => !entry.timeInterval.end);
          if (!running) throw noTimer();
          running.timeInterval = { ...running.timeInterval, end: request.end };
          return running;
        },
      },
    };
  }

  it("stops the timer that the handler decided on", async () => {
    const world = person([structuredClone(old)]);
    expect(await stopTimer(world, old, { end: end + 400 })).toMatchObject({
      status: "stopped",
      entry: { id: "old", timeInterval: { end: "2026-01-12T20:00:00.000Z" } },
    });
  });

  it("sends nothing when another timer runs, or the same one with another start", async () => {
    const next = { ...old, id: "new", ...span("2026-01-12T19:59:00Z", null) } as Entry;
    const corrected = { ...old, ...span("2026-01-12T19:00:00Z", null) } as Entry;
    for (const running of [[next], [corrected], []]) {
      const world = person(structuredClone(running));
      expect(await stopTimer(world, old, { end })).toEqual({ status: "not-running" });
      expect(world.sends()).toBe(0);
    }
  });

  const restart = (entries: Entry[]) => {
    entries[0]!.timeInterval.end = "2026-01-12T19:59:00Z";
    entries.push({ ...old, id: "new", ...span("2026-01-12T19:59:00Z", null) } as Entry);
  };

  it("does not stop a timer that the person starts while the stop waits for a rate limit", async () => {
    const entries = [structuredClone(old)];
    const world = person(entries, () => {
      restart(entries);
      throw refused();
    });
    expect(await stopTimer(world, old, { end })).toEqual({ status: "not-running" });
    expect(world.sends()).toBe(1);
    expect(entries[1]?.timeInterval.end).toBeNull();
  });

  it("says when Clockify stopped another timer between the read and the write", async () => {
    const entries = [structuredClone(old)];
    const world = person(entries, () => restart(entries));
    expect(await stopTimer(world, old, { end })).toMatchObject({
      status: "other-stopped",
      entry: { id: "new" },
    });
  });

  it("knows another timer with the same start by its ID", async () => {
    const entries = [structuredClone(old)];
    const world = person(entries, () => {
      entries[0]!.timeInterval.end = "2026-01-12T19:59:00Z";
      entries.push({ ...structuredClone(old), id: "new" });
    });
    expect(await stopTimer(world, old, { end })).toMatchObject({
      status: "other-stopped",
      entry: { id: "new" },
    });
  });

  /** Run without the pauses between the reads after an unclear answer. */
  const unpaused = () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setTimerTickMode("nextTimerAsync");
    onTestFinished(() => void vi.useRealTimers());
  };

  it("says that no timer runs when the person deletes it before the write", async () => {
    const entries = [structuredClone(old)];
    const world = person(entries, () => void entries.splice(0));
    expect(await stopTimer(world, old, { end })).toEqual({ status: "not-running" });
    expect(world.sends()).toBe(1);
  });

  it("says at once that Clockify refuses the stop, with Clockify's message", async () => {
    const entries = [structuredClone(old)];
    // Recorded: a workspace that requires a description does not stop a timer without one.
    const message =
      "Time entry couldn't be created. Description is required field. Please change your input or update your workspace settings.";
    const world = person(entries, () => {
      throw new BadRequestError({ message, code: 501 });
    });
    expect(await stopTimer(world, old, { end })).toMatchObject({
      status: "refused",
      statusCode: 400,
      message,
    });
    expect(world.sends()).toBe(1);
  });

  it("reads the entry back after a lost answer, and tells its own end from another", async () => {
    unpaused();
    for (const [stored, status] of [
      ["2026-01-12T20:00:00.000Z", "stopped"],
      // The person stopped the timer a minute before.
      ["2026-01-12T19:59:00Z", "not-running"],
    ] as const) {
      const entries = [structuredClone(old)];
      const world = person(entries, () => {
        entries[0]!.timeInterval.end = stored;
        throw new TypeError("fetch failed");
      });
      expect(await stopTimer(world, old, { end }), stored).toMatchObject({ status });
      expect(world.sends()).toBe(1);
    }
  });

  it("stops an overdue timer of the emulated Clockify, once", async () => {
    const parentOrigin = "https://app.clockify.me";
    const addon = defineAddon({
      key: "stop-timer",
      name: "Stop timer",
      baseUrl: "https://stop-timer.example",
      store: "sqlite",
      components: {
        page: component.sidebar({
          handler: () => "Timers",
          views: {
            stop: view({
              path: "/api/stop",
              uses: [
                "timeEntries.listInProgress",
                "timeEntries.listForUser",
                "timeEntries.updateForUser",
              ],
              async handler(ctx) {
                const timer = (await listAll(ctx.clockify.timeEntries.listInProgress)).at(0);
                if (!timer) return json({ status: "none" });
                const stopped = await stopTimer(ctx.clockify, timer as never, { end });
                return json({ status: stopped.status });
              },
            }),
          },
        }),
      },
    });
    const { manifest } = await addon.compile();
    const emulator = emulateAddon({
      manifest,
      now: "2026-01-12T21:00:00Z",
      seed: {
        entries: [{ id: "5eed00000000000000000001", ...span("2026-01-12T08:00:00Z", null) }],
      },
      handler: (request) => app.fetchHandler(request),
    });
    const db = createSqliteDatabase(":memory:");
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const app = await addon.ready({
      parentOrigin,
      publicKey: emulator.publicKeyPem,
      fetch: emulator.fetch,
      db,
      codec: createClockifyAesGcmTokenCodec(key),
    });
    onTestFinished(async () => {
      await app.shutdown();
      await emulator.close();
      await db.close();
    });
    expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
    const call = async () => {
      const reply = await emulator.sendFromComponent("/api/stop");
      return (await reply.json()) as { status: string };
    };
    expect(await call()).toEqual({ status: "stopped" });
    expect(await call()).toEqual({ status: "none" });
  }, 30_000);
});
