import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  defineAddon,
  job,
  json,
  managedSettings,
  text,
  writeOnce,
  type HandlerContext,
} from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { openTwin } from "../src/testing";

/*
 * Somebody waits for the answer to a request: a person for a page, view, action or link, and Clockify for a webhook or
 * a lifecycle call. A pause that Clockify asks for after a 429 can be longer than both wait, and so can the time until a
 * write that got no clear answer shows in Clockify. Nobody waits for a job.
 */
const NAME = "Checked";
const uses = ["tags.create", "tags.list"] as const;
type Clockify = HandlerContext<(typeof uses)[number]>["clockify"];

const add = (clockify: Clockify, name = NAME) =>
  writeOnce(() => clockify.tags.create({ name }), {
    readBack: async () => (await clockify.tags.list()).find((tag) => tag.name === name),
  });

/** What the handler of the settings event does. The setting `work` names it. */
const WORKS = {
  nothing: () => undefined,
  read: (clockify: Clockify) => clockify.tags.list(),
  /** A write that is not sent again, and an error of its own that does not name the cause. */
  plain: (clockify: Clockify) =>
    clockify.tags.create({ name: NAME }).catch(() => {
      throw new Error("The tag was not saved.");
    }),
  async write(clockify: Clockify) {
    const result = await add(clockify);
    if (result.status !== "applied") throw new Error(result.status);
  },
  async ten(clockify: Clockify) {
    for (let index = 1; index <= 10; index++) {
      const result = await add(clockify, `${NAME} ${index}`);
      if (result.status !== "applied") throw new Error(result.status);
    }
  },
  mistake() {
    throw new Error("own mistake");
  },
};
type Work = keyof typeof WORKS;

const addon = defineAddon({
  key: "request-time",
  name: "Request time",
  baseUrl: "https://time.example",
  store: "sqlite",
  settings: managedSettings({
    tabs: {
      general: {
        name: "General",
        settings: {
          work: text({ name: "Work", value: "nothing" }),
        },
      },
    },
  }),
  onSettingsUpdated: {
    uses,
    async handler(ctx) {
      await WORKS[ctx.settings.work as Work](ctx.clockify);
    },
  },
  actions: (action) => ({
    list: action({ uses, handler: async (ctx) => json(await ctx.clockify.tags.list()) }),
    report: action({
      uses: ["reports.summary"],
      handler: async (ctx) =>
        json(
          await ctx.clockify.reports.summary({
            body: {
              dateRangeStart: "2026-10-01T00:00:00.000Z",
              dateRangeEnd: "2026-10-31T23:59:59.999Z",
              summaryFilter: { groups: ["PROJECT"] },
            },
          }),
        ),
    }),
    add: action({ uses, handler: async (ctx) => json(await add(ctx.clockify)) }),
    addAndCount: action({
      uses,
      async handler(ctx) {
        const { status } = await add(ctx.clockify);
        return json({ status, tags: (await ctx.clockify.tags.list()).length });
      },
    }),
    addTen: action({
      uses,
      async handler(ctx) {
        for (let index = 1; index <= 10; index++) {
          const result = await add(ctx.clockify, `${NAME} ${index}`);
          if (result.status !== "applied") throw result.error;
        }
        return json({ ok: true });
      },
    }),
    later: action({
      async handler(ctx) {
        await ctx.jobs.start("add", { subjectId: "tag" });
        return json({ ok: true });
      },
    }),
  }),
  webhooks: (webhook) => ({
    clients: webhook({
      events: ["NEW_CLIENT"],
      uses,
      async handler(ctx) {
        const result = await add(ctx.clockify);
        if (result.status !== "applied") throw new Error(result.status);
      },
    }),
  }),
  jobs: { add: job({ uses, run: async (ctx) => ({ status: (await add(ctx.clockify)).status }) }) },
});

const JOB =
  "Let it start a job with ctx.jobs.start, and send each write there with writeOnce, which waits and sends it again.";

/**
 * `delay` is the time in milliseconds that Clockify needs for each answer. `silent` is a part of the address whose
 * requests Clockify accepts and never answers. `refusedCreate` is the number of the create
 * that Clockify refuses with a pause of 30 s.
 */
async function open({ delay = 0, refusedCreate = 0, silent = "" } = {}) {
  let creates = 0;
  const hung: string[] = [];
  const twin = await openTwin({
    addon,
    emulate: emulateAddon,
    emulator: { now: "2026-11-02T08:00:00.000Z" },
    async database() {
      const db = createSqliteDatabase(":memory:");
      return { db, close: () => db.close() };
    },
    async transport(request, next) {
      if (silent && request.url.includes(silent)) {
        hung.push(request.method);
        const { signal } = request;
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason as Error)),
        );
      }
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      if (request.method === "POST" && ++creates === refusedCreate)
        return Response.json(
          { code: 429, message: "Too many requests" },
          { status: 429, headers: { "retry-after": "30" } },
        );
      return next(request);
    },
  });
  onTestFinished(() => twin.close());
  const sent = (action: string) =>
    twin.clock.requests.filter((request) => request.action === action).length;
  /** The answer of an action, and the seconds until it came. */
  async function call(path: string) {
    const began = twin.now();
    const { status, body } = await twin.call(path, { method: "POST" });
    return { status, body, seconds: (twin.now() - began) / 1_000 };
  }
  /** The answer to a changed setting, and the seconds until it came. */
  async function save(work: Work) {
    const began = twin.now();
    const { status } = await twin.clock.sendLifecycle("SETTINGS_UPDATED", {
      settings: [{ id: "work", name: "Work", value: work }],
    });
    return { status, seconds: (twin.now() - began) / 1_000 };
  }
  const refuse = (retryAfter: number, operation = "tags.create") =>
    twin.clock.inject({ kind: "clockify-429", operation, retryAfter, remaining: 1 });
  const tags = async () =>
    ((await twin.user("GET", "/tags")).body as { name: string }[]).filter(({ name }) =>
      name.startsWith(NAME),
    ).length;
  return { twin, sent, call, save, refuse, tags, hung };
}

describe("the time of a request", { timeout: 60_000 }, () => {
  it("ends a write at once when Clockify asks for a longer pause than a person waits", async () => {
    const { call, refuse, sent } = await open();
    refuse(30);
    const { status, body, seconds } = await call("/actions/add");
    expect({ status, body }).toMatchObject({
      status: 200,
      body: { status: "rate-limited", sends: 1, retryAfterMs: 30_000 },
    });
    expect(seconds).toBeLessThan(1);
    expect(sent("tags.create")).toBe(1);
  });

  it("waits for a pause that ends in time, and sends the write again", async () => {
    const { call, refuse, sent, tags } = await open();
    refuse(5);
    const { body, seconds } = await call("/actions/add");
    expect(body).toMatchObject({ status: "applied", readBack: false });
    expect(seconds).toBeGreaterThanOrEqual(5);
    expect(seconds).toBeLessThan(10);
    expect(sent("tags.create")).toBe(2);
    expect(await tags()).toBe(1);
  });

  it("answers a later call at once when the pause of the workspace outlasts the person", async () => {
    const { call, refuse, sent } = await open();
    refuse(30);
    const { status, body, seconds } = await call("/actions/addAndCount");
    expect(status).toBe(503);
    expect(body).toEqual({
      error: "Clockify received too many requests. Try again in 30 seconds.",
    });
    expect(seconds).toBeLessThan(1);
    expect(sent("tags.list")).toBe(0);
  });

  it("looks for a write without a clear answer, and answers in time", async () => {
    const { twin, call, sent } = await open();
    twin.clock.inject({ kind: "server-error", operation: "tags.create", remaining: 1 });
    const { body, seconds } = await call("/actions/add");
    expect(body).toMatchObject({ status: "unresolved", readBack: "absent" });
    expect(seconds).toBeGreaterThanOrEqual(5);
    expect(seconds).toBeLessThan(25);
    expect(sent("tags.create")).toBe(1);
    expect(sent("tags.list")).toBeGreaterThan(0);
  });

  it("says how much is saved when the work stops in the middle", async () => {
    const { call, tags } = await open({ refusedCreate: 4 });
    const { status, body, seconds } = await call("/actions/addTen");
    expect({ status, body }).toEqual({
      status: 500,
      body: {
        error:
          "Clockify received too many requests. 3 changes are already saved in Clockify. Check Clockify before you try again, in 30 seconds or later.",
      },
    });
    expect(seconds).toBeLessThan(1);
    expect(await tags()).toBe(3);
  });

  it.each([
    ["a read", "/actions/list", "/tags"],
    ["a report, which is a POST", "/actions/report", "/reports/summary"],
  ])(
    "ends %s that Clockify never answers when a person has waited long enough",
    async (_, path, silent) => {
      const { call, hung } = await open({ silent });
      const { status, body, seconds } = await call(path);
      expect({ status, body }).toEqual({
        status: 503,
        body: { error: "Clockify did not answer this request. Try again in 30 seconds." },
      });
      expect(seconds).toBeGreaterThanOrEqual(25);
      expect(seconds).toBeLessThan(27);
      expect(hung).toHaveLength(1);
    },
  );

  it("stops neither many reads that take longer together nor one write", async () => {
    const { twin, call } = await open({ delay: 11_000 });
    const { status, body, seconds } = await call("/actions/addAndCount");
    expect({ status, body }).toEqual({ status: 200, body: { status: "applied", tags: 2 } });
    expect(seconds).toBeGreaterThanOrEqual(22);
    const slow = await open({ delay: 26_000 });
    expect((await slow.call("/actions/add")).body).toMatchObject({ status: "applied" });
    expect(twin.errors).toEqual([]);
  });

  it("lets a job wait as long as Clockify asks", async () => {
    const { twin, call, refuse, sent, tags } = await open();
    refuse(30);
    await call("/actions/later");
    expect(await twin.finished("tag")).toBe("succeeded");
    expect(sent("tags.create")).toBe(2);
    expect(await tags()).toBe(1);
  });
});

describe("the time that Clockify waits", { timeout: 60_000 }, () => {
  it("fails a webhook at once, and the one that Clockify sends again does the work", async () => {
    const { twin, refuse, sent, tags } = await open();
    refuse(30);
    expect((await twin.user("POST", "/clients", { name: "Acme" })).status).toBe(201);
    await twin.advance(5_000);
    // Clockify sends it again, so the handler is right as it is.
    expect(twin.errors).toEqual(["router: rate-limited"]);
    expect(sent("tags.create")).toBe(1);
    await twin.advance(3_600_000);
    expect(sent("tags.create")).toBe(2);
    expect(await tags()).toBe(1);
  });

  it("repeats a read and a write of a settings event while there is time", async () => {
    const { twin, save, refuse, sent } = await open();
    for (const [work, operation] of [
      ["read", "tags.list"],
      ["write", "tags.create"],
    ] as const) {
      refuse(2, operation);
      const { status, seconds } = await save(work);
      expect({ work, status, sent: sent(operation) }).toEqual({ work, status: 204, sent: 2 });
      expect(seconds).toBeGreaterThanOrEqual(2);
      expect(seconds).toBeLessThan(7);
    }
    expect(twin.errors).toEqual([]);
  });

  it("names the job when a settings event fails after a rate limit, whatever the handler threw", async () => {
    const { twin, save, refuse } = await open();
    const failed = "router: The handler of SETTINGS_UPDATED failed after Clockify limited the rate";
    refuse(1);
    expect(await save("plain")).toEqual({ status: 500, seconds: expect.any(Number) });
    expect(twin.errors).toEqual([`${failed}. ${JOB} Caused by: The tag was not saved.`]);
    refuse(30, "tags.list");
    const read = await save("read");
    expect(read.status).toBe(500);
    expect(read.seconds).toBeLessThan(7);
    expect(twin.errors[1]).toContain(
      `${failed}. ${JOB} Caused by: Clockify request failed (HTTP 429)`,
    );
    // The error of the add-on itself stays as it is.
    expect((await save("mistake")).status).toBe(500);
    expect(twin.errors[2]).toBe("router: own mistake");
  });

  it("says how many changes a settings event sent before it failed", async () => {
    const { twin, save, tags } = await open({ refusedCreate: 4 });
    expect((await save("ten")).status).toBe(500);
    expect(twin.errors).toEqual([
      `router: The handler of SETTINGS_UPDATED failed after Clockify limited the rate, and 3 of its changes can be saved. ${JOB} Caused by: rate-limited`,
    ]);
    expect(await tags()).toBe(3);
  });

  it("names the job when a handler took longer than Clockify waits, also when it finished", async () => {
    const late = (event: string) =>
      `router: The handler of ${event} took longer than the 7 s that it has for its answer. ${JOB}`;
    const { twin, save, tags } = await open({ delay: 800 });
    const { status, seconds } = await save("ten");
    expect(status).toBe(204);
    expect(seconds).toBeGreaterThan(7);
    expect(twin.errors).toEqual([late("SETTINGS_UPDATED")]);
    expect(await tags()).toBe(10);

    const slow = await open({ delay: 7_500 });
    await slow.twin.user("POST", "/clients", { name: "Acme" });
    await slow.twin.advance(10_000);
    expect(slow.twin.errors).toEqual([late("NEW_CLIENT")]);
  });
});
