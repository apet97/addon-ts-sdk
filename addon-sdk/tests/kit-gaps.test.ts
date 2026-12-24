import { describe, expect, expectTypeOf, it, onTestFinished } from "vitest";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { handleFetchRequest } from "../src/adapters/fetch";
import {
  action,
  AddonDefinitionError,
  clockHourIn,
  component,
  csv,
  dayWindow,
  defineAddon,
  EMPTY_TEXT_SETTING_VALUE,
  entryHours,
  HttpError,
  listAll,
  managedSettings,
  number,
  round,
  text,
  link,
  timeEntriesIn,
  view,
  type CompiledAddon,
} from "../src/define";
import { startOfDayIn as peerStartOfDayIn } from "@apet97/clockify115-sdk/dates";
import { startOfDayIn } from "../src/define/days";
import { compilePathPattern } from "../src/shared/path";
import { Addon } from "../src/shared/addon";

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const all: T[] = [];
  for await (const item of items) all.push(item);
  return all;
}

const base = { key: "kit-gaps", name: "Kit gaps", baseUrl: "https://gaps.example" };
const parentOrigin = "https://app.clockify.me";
const page = () => "<p>home</p>";

async function emulate(addon: CompiledAddon, timezone?: string) {
  const { manifest } = await addon.compile();
  const emulator = emulateAddon({ manifest, handler: (request) => addon.fetchHandler(request) });
  await addon.ready({ parentOrigin, publicKey: emulator.publicKeyPem, fetch: emulator.fetch });
  onTestFinished(() => emulator.close());
  await emulator.sendLifecycle("INSTALLED");
  const call = async (path: string, init: { method?: "GET" | "POST"; body?: unknown } = {}) => {
    const response = await emulator.sendFromComponent(path, { ...init, timezone });
    const type = response.headers.get("content-type") ?? "";
    return {
      status: response.status,
      body: type.startsWith("application/json") ? await response.json() : await response.text(),
      type,
    };
  };
  return { emulator, call, manifest };
}

describe("empty text settings", () => {
  const settings = managedSettings({
    tabs: {
      general: {
        name: "General",
        settings: {
          tags: text({ name: "Extra tags" }),
          note: { name: "Note", type: "TXT", value: "", accessLevel: "ADMINS" },
          site: link({ name: "Site", value: "" }),
          greeting: text({ name: "Greeting", value: "Hi" }),
        },
      },
    },
  });
  const addon = defineAddon({
    ...base,
    settings,
    components: {
      home: component.sidebar({ handler: page }),
    },
    views: { values: view({ handler: (ctx) => ctx.settings }) },
  });

  it("declares an empty default that Clockify's schema accepts and handlers read as empty", async () => {
    const { manifest, call, emulator } = await emulate(addon);
    const fields = (manifest.settings as { tabs: { settings: { id: string; value: unknown }[] }[] })
      .tabs[0].settings;
    expect(Object.fromEntries(fields.map(({ id, value }) => [id, value]))).toStrictEqual({
      tags: EMPTY_TEXT_SETTING_VALUE,
      note: EMPTY_TEXT_SETTING_VALUE,
      site: EMPTY_TEXT_SETTING_VALUE,
      greeting: "Hi",
    });
    await emulator.sendComponent();
    expect((await call("/views/values")).body).toStrictEqual({
      tags: "",
      note: "",
      site: "",
      greeting: "Hi",
    });
    const saved = [
      { id: "tags", name: "Extra tags", value: "a, b" },
      { id: "note", name: "Note", value: EMPTY_TEXT_SETTING_VALUE },
      { id: "site", name: "Site", value: "" },
      { id: "greeting", name: "Greeting", value: " " },
    ];
    expect((await emulator.sendLifecycle("SETTINGS_UPDATED", { settings: saved })).ok).toBe(true);
    expect((await call("/views/values")).body).toStrictEqual({
      tags: "a, b",
      note: "",
      site: "",
      greeting: "",
    });
  });

  it("still refuses an empty default for a type without one", async () => {
    const broken = managedSettings({
      tabs: {
        t: {
          name: "T",
          settings: { n: { name: "N", type: "NUMBER", accessLevel: "ADMINS" } as never },
        },
      },
    });
    await expect(defineAddon({ ...base, settings: broken }).compile()).rejects.toThrow(
      AddonDefinitionError,
    );
  });
});

describe("number settings", () => {
  const settings = managedSettings({
    tabs: {
      general: {
        name: "General",
        settings: { days: number({ name: "Days to keep", value: 30 }) },
        groups: {
          limits: {
            title: "Limits",
            settings: {
              hours: number({ name: "Daily hours", value: 7.5, fractions: true }),
              people: number({ name: "People", value: 3 }),
            },
          },
        },
      },
    },
  });
  const addon = defineAddon({
    ...base,
    settings,
    components: { home: component.sidebar({ handler: page }) },
    views: { values: view({ handler: (ctx) => ctx.settings }) },
  });
  const field = (id: string, value: number) => ({ id, name: id, value });

  it("refuses a fraction for a whole number, says why, and keeps the saved values", async () => {
    const { emulator, call, manifest } = await emulate(addon);
    // Clockify's schema does not know the option.
    expect(JSON.stringify(manifest)).not.toContain("fractions");
    const save = (...settings: ReturnType<typeof field>[]) =>
      emulator.sendLifecycle("SETTINGS_UPDATED", { settings });
    expect((await save(field("days", 14), field("hours", 6.25))).status).toBe(204);
    // The rule holds for a setting of a tab and for one in a group.
    for (const [id, name] of [
      ["days", "Days to keep"],
      ["people", "People"],
    ] as const) {
      const refused = await save(field(id, 15.5), field("hours", 8));
      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual({
        error: `Enter a whole number for "${name}". 15.5 is not a whole number. The add-on keeps its earlier settings.`,
      });
    }
    expect((await call("/views/values")).body).toEqual({ days: 14, hours: 6.25, people: 3 });
  });

  it("refuses a default that the setting does not take, and the option on another type", async () => {
    const compiled = (field: object) =>
      defineAddon({
        ...base,
        settings: managedSettings({
          tabs: { t: { name: "T", settings: { limit: field as never } } },
        }),
      }).compile();
    await expect(compiled(number({ name: "Limit", value: 7.5 }))).rejects.toThrow(
      /limit has the default 7\.5 but takes whole numbers only.*fractions/,
    );
    await expect(compiled({ ...text({ name: "Limit" }), fractions: true })).rejects.toThrow(
      /only a NUMBER setting/,
    );
  });
});

describe("path parameters", () => {
  it("matches :name segments after exact paths and decodes them", () => {
    const pattern = compilePathPattern("/api/sweeps/:jobId/rows/:row")!;
    expect(pattern.match("/api/sweeps/a%20b/rows/7")).toStrictEqual({ jobId: "a b", row: "7" });
    expect(pattern.match("/api/sweeps/a/rows")).toBeUndefined();
    expect(pattern.match("/api/sweeps/a/cols/7")).toBeUndefined();
    expect(pattern.match("/api/sweeps/%E0%A4%A/rows/7")).toBeUndefined();
    expect(compilePathPattern("/api/sweeps")).toBeUndefined();
  });

  const progress = view({
    path: "/api/sweeps/:jobId",
    handler: (ctx) => {
      expectTypeOf(ctx.params.jobId).toEqualTypeOf<string>();
      if (ctx.params.jobId === "missing") throw new HttpError(404, "No such sweep.");
      return { jobId: ctx.params.jobId };
    },
  });
  const latest = view({ path: "/api/sweeps/latest", handler: () => ({ latest: true }) });
  const cancel = action({
    path: "/api/sweeps/:jobId/cancel",
    handler: (ctx) => ({ cancelled: ctx.params.jobId }),
  });
  const addon = defineAddon({
    ...base,
    components: { home: component.sidebar({ handler: page }) },
    views: { progress, latest },
    actions: { cancel },
  });

  it("routes views and actions with path parameters on the Fetch runtime", async () => {
    const { call } = await emulate(addon);
    expect(await call("/api/sweeps/job-1")).toMatchObject({
      status: 200,
      body: { jobId: "job-1" },
    });
    expect(await call("/api/sweeps/latest")).toMatchObject({ body: { latest: true } });
    expect(await call("/api/sweeps/job-2/cancel", { method: "POST" })).toMatchObject({
      body: { cancelled: "job-2" },
    });
    expect(await call("/api/sweeps/missing")).toMatchObject({
      status: 404,
      body: { error: "No such sweep." },
    });
    expect((await call("/api/sweeps/a/b")).status).toBe(404);
    expect((await call("/api/sweeps/job-1", { method: "POST" })).status).toBe(405);
  });

  it("checks the signature before the parameters reach a handler", async () => {
    await emulate(addon);
    const response = await addon.fetchHandler(
      new Request(base.baseUrl + "/api/sweeps/job-1", {
        headers: { "sec-fetch-site": "same-origin" },
      }),
    );
    expect(response.status).toBe(401);
  });

  it("refuses parameters where Clockify calls an exact path, and ambiguous routes", async () => {
    for (const bad of [
      { components: { home: component.sidebar({ path: "/home/:id", handler: page }) } },
      {
        views: {
          a: view({ path: "/api/:x", handler: page }),
          b: view({ path: "/api/:y", handler: page }),
        },
      },
      { views: { a: view({ path: "/api/:x/:x", handler: page }) } },
      { webhooks: [{ events: "NEW_TAG" as const, path: "/hooks/:id", handler: () => undefined }] },
    ])
      await expect(defineAddon({ ...base, ...bad } as never).compile()).rejects.toThrow(
        AddonDefinitionError,
      );
  });

  it("routes parameters in the base router for every adapter", async () => {
    class Plain extends Addon<object> {}
    const router = new Plain({});
    router.registerHandler("/items/:id", "GET", (request) => ({
      status: 200,
      body: { id: request.params?.id },
    }));
    const response = await handleFetchRequest(router, new Request("https://x.example/items/42"));
    expect(await response.json()).toStrictEqual({ id: "42" });
  });
});

describe("declared inputs", () => {
  const totals = view({
    path: "/api/totals",
    query: { start: "date", end: "date", project: "string?", top: "integer?", ids: "string[]?" },
    handler: (ctx) => {
      expectTypeOf(ctx.query.start).toEqualTypeOf<string>();
      expectTypeOf(ctx.query.top).toEqualTypeOf<number | undefined>();
      return { ...ctx.query, window: ctx.days(ctx.query.start, ctx.query.end), zone: ctx.timeZone };
    },
  });
  const raw = view({ path: "/api/raw", handler: (ctx) => ctx.query });
  const sweep = action({
    path: "/api/sweep",
    body: { from: "date", to: "date", userIds: "string[]", dryRun: "boolean?" },
    handler: (ctx) => ctx.body as object,
  });
  const addon = defineAddon({
    ...base,
    components: { home: component.sidebar({ handler: page }) },
    views: { totals, raw },
    actions: { sweep },
  });

  it("checks and converts query parameters and gives local day windows", async () => {
    const { call } = await emulate(addon, "Asia/Tokyo");
    expect(
      await call("/api/totals?start=2026-12-01&end=2026-12-02&top=3&ids=a,b&ids=c"),
    ).toStrictEqual({
      status: 200,
      type: expect.stringContaining("json"),
      body: {
        start: "2026-12-01",
        end: "2026-12-02",
        top: 3,
        ids: ["a", "b", "c"],
        window: { start: "2026-11-30T15:00:00.000Z", end: "2026-12-02T15:00:00.000Z" },
        zone: "Asia/Tokyo",
      },
    });
    expect(await call("/api/totals?start=2026-02-30&top=1.5")).toMatchObject({
      status: 400,
      body: {
        errors: {
          start: "Enter a date as YYYY-MM-DD.",
          end: "Enter a value.",
          top: "Enter a whole number.",
        },
      },
    });
    expect(await call("/api/totals?start=2026-12-03&end=2026-12-02")).toMatchObject({
      status: 400,
      body: { error: "The end date is before the start date." },
    });
    expect((await call("/api/raw?a=1&a=2&b=x")).body).toStrictEqual({ a: "1", b: "x" });
  });

  // Measured on developer.clockify.me (clockify-ts-sdk spec/evidence/recordings/addon-token.json): the owner's
  // component token has no timezone claim, so the day windows fall back to UTC.
  it("uses UTC when the component token carries no time zone, as Clockify's does", async () => {
    const { call } = await emulate(addon);
    expect((await call("/api/totals?start=2026-12-01&end=2026-12-01")).body).toMatchObject({
      window: { start: "2026-12-01T00:00:00.000Z", end: "2026-12-02T00:00:00.000Z" },
      zone: "UTC",
    });
  });

  it("checks a declared action body", async () => {
    const { call } = await emulate(addon);
    const body = { from: "2026-12-01", to: "2026-12-31", userIds: ["u1"], extra: 1 };
    expect(await call("/api/sweep", { method: "POST", body })).toMatchObject({
      status: 200,
      body: { from: "2026-12-01", to: "2026-12-31", userIds: ["u1"] },
    });
    // A form sends a list of values for each field, with one empty text for a field left empty.
    const form = { from: ["2026-12-01"], to: ["2026-12-31"], userIds: ["u1"], dryRun: [""] };
    expect(await call("/api/sweep", { method: "POST", body: form })).toMatchObject({
      status: 200,
      body: { from: "2026-12-01", to: "2026-12-31", userIds: ["u1"] },
    });
    // The items of a list arrive as they were sent. One text can hold several values: a text box sends it.
    for (const [sent, got] of [
      [
        ["Paris, France", "Rome"],
        ["Paris, France", "Rome"],
      ],
      [["u1, u2"], ["u1", "u2"]],
      ["u1,u2", ["u1", "u2"]],
    ])
      expect(
        await call("/api/sweep", { method: "POST", body: { ...body, userIds: sent } }),
      ).toMatchObject({ status: 200, body: { userIds: got } });
    expect(
      await call("/api/sweep", {
        method: "POST",
        body: { from: "x", userIds: [], dryRun: "maybe" },
      }),
    ).toMatchObject({
      status: 400,
      body: {
        errors: { from: expect.any(String), to: "Enter a value.", userIds: "Enter a value." },
      },
    });
  });

  it("refuses unknown types, a GET body and a body next to parseBody", async () => {
    for (const routes of [
      { views: { a: view({ query: { a: "text" } as never, handler: page }) } },
      { views: { a: view({ body: { a: "date" } } as never) } },
      {
        actions: {
          a: action({ body: { a: "date" }, parseBody: (x: unknown) => x, handler: page }),
        },
      },
    ])
      await expect(defineAddon({ ...base, ...routes } as never).compile()).rejects.toThrow(
        AddonDefinitionError,
      );
  });
});

describe("report helpers", () => {
  it("bounds calendar days in a time zone, across daylight saving", () => {
    expect(dayWindow("2026-03-29", "2026-03-29", "Europe/Berlin")).toStrictEqual({
      start: "2026-03-28T23:00:00.000Z",
      end: "2026-03-29T22:00:00.000Z",
    });
    expect(dayWindow("2026-12-16")).toStrictEqual({
      start: "2026-12-16T00:00:00.000Z",
      end: "2026-12-17T00:00:00.000Z",
    });
    expect(() => dayWindow("2026-12-16", "2026-12-15")).toThrow(HttpError);
    expect(() => dayWindow("2026-12-16", undefined, "Mars/Olympus")).toThrow(/time zone/);
  });

  it("finds the instant of a clock hour on the day of a clock change", () => {
    const at = (day: string, hour: number, zone = "America/New_York") =>
      clockHourIn(day, hour, zone);
    expect(at("2026-11-01", 9)).toBe("2026-11-01T14:00:00.000Z");
    expect(at("2026-10-31", 9)).toBe("2026-10-31T13:00:00.000Z");
    expect(at("2026-03-08", 9)).toBe("2026-03-08T13:00:00.000Z");
    expect(at("2026-11-01", 9.5)).toBe("2026-11-01T14:30:00.000Z");
    // 01:00 comes twice on 1 November: the first one. 02:30 does not exist on 8 March: 03:30.
    expect(at("2026-11-01", 1)).toBe("2026-11-01T05:00:00.000Z");
    expect(at("2026-03-08", 2.5)).toBe("2026-03-08T07:30:00.000Z");
    // Hour 0 is the first instant of the day, also where the clock skips midnight.
    for (const [day, zone] of [
      ["2026-11-01", "America/New_York"],
      ["2023-09-03", "America/Santiago"],
      ["2026-04-05", "Australia/Lord_Howe"],
      ["2026-06-01", "Pacific/Kiritimati"],
    ] as const)
      expect(at(day, 0, zone)).toBe(startOfDayIn(day, zone));
    expect(() => at("2026-02-30", 9)).toThrow(RangeError);
    expect(() => at("2026-03-08", 24)).toThrow(RangeError);
    expect(() => at("2026-03-08", 9, "Mars/Olympus")).toThrow(RangeError);
  });

  it("finds each day's first instant as the SDK's startOfDayIn does", () => {
    const zones = [
      "UTC",
      "Europe/Berlin",
      "America/Sao_Paulo",
      "America/Havana",
      "Asia/Beirut",
      "Pacific/Apia",
      "Pacific/Chatham",
      "Australia/Lord_Howe",
      "America/St_Johns",
      "Asia/Kathmandu",
    ];
    const days = [
      "2011-12-30",
      "2024-02-29",
      "2026-03-08",
      "2026-03-29",
      "2026-04-05",
      "2026-10-25",
      "2026-11-01",
      "2018-11-04",
      "0001-01-01",
      "9999-12-31",
    ];
    for (const zone of zones)
      for (const day of days)
        expect([zone, day, startOfDayIn(day, zone)]).toStrictEqual([
          zone,
          day,
          peerStartOfDayIn(day, zone),
        ]);
  });

  it("rounds without binary drift", () => {
    expect(round(1.005, 2)).toBe(1.01);
    expect(round(2.675, 2)).toBe(2.68);
    expect(round(-1.005, 2)).toBe(-1.01);
    expect(round(10 / 3, 1)).toBe(3.3);
  });

  it("writes RFC 4180 CSV", async () => {
    const result = csv(
      ["date", "note"],
      [
        ["2026-12-16", 'say "hi", then\nleave'],
        ["x", null],
      ],
      {
        filename: 'a"b.csv',
      },
    );
    expect(result.value).toStrictEqual({
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "cache-control": "no-store",
        "content-disposition": 'attachment; filename="a_b.csv"',
      },
      body: 'date,note\n2026-12-16,"say ""hi"", then\nleave"\nx,\n',
    });
  });

  it("writes a text that a spreadsheet would run as a formula as a text", () => {
    const { value } = csv(
      ["=header", "amount"],
      [
        ['=HYPERLINK("https://x.example","Pay")', -5],
        ["+1", 2.5],
        ["-1", 0],
        ["@SUM(A1)", null],
        ["\tx", true],
        ["\rx", undefined],
        ["a = b", -0.25],
      ],
    );
    expect(value.body).toBe(
      `'=header,amount\n"'=HYPERLINK(""https://x.example"",""Pay"")",-5\n'+1,2.5\n'-1,0\n'@SUM(A1),\n'\tx,true\n"'\rx",\na = b,-0.25\n`,
    );
  });

  it("lists complete pages and every user's finished entries in a window once", async () => {
    const pages = (rows: number) => (request: { page?: number; "page-size"?: number }) => {
      const size = request["page-size"]!;
      const first = (request.page! - 1) * size;
      return Promise.resolve(
        Array.from({ length: Math.max(0, Math.min(size, rows - first)) }, (_, i) => ({
          id: String(first + i),
        })),
      );
    };
    expect(await listAll(pages(450))).toHaveLength(450);

    const at = (day: string, hours: number, end = true) => ({
      start: `${day}T10:00:00Z`,
      end: end ? new Date(Date.parse(`${day}T10:00:00Z`) + hours * 3_600_000).toISOString() : null,
    });
    const entries: Record<
      string,
      { id: string; timeInterval: { start: string; end: string | null } }[]
    > = {
      u1: [
        { id: "e1", timeInterval: at("2026-12-16", 2) },
        { id: "e2", timeInterval: at("2026-12-17", 1) },
        { id: "running", timeInterval: at("2026-12-16", 0, false) },
      ],
      u2: [{ id: "e3", timeInterval: at("2026-12-16", 1.5) }],
    };
    const clockify = {
      users: { list: () => Promise.resolve([{ id: "u1" }, { id: "u2" }]) },
      timeEntries: {
        listForUser: (request: { userId: string; page?: number }) =>
          Promise.resolve(request.page === 1 ? entries[request.userId] : []),
      },
    };
    const window = dayWindow("2026-12-16");
    const found = await collect(timeEntriesIn(clockify as never, window, { types: "all" }));
    expect(found.map((entry) => (entry as { id: string }).id)).toStrictEqual(["e1", "e3"]);
    expect(found.map(entryHours)).toStrictEqual([2, 1.5]);
    const mine = await collect(
      timeEntriesIn(clockify as never, window, { userId: "u1", running: true, types: "all" }),
    );
    expect(mine.map((entry) => (entry as { id: string }).id)).toStrictEqual(["e1", "running"]);
  });
});

describe("a write that Clockify is known to refuse", () => {
  it("answers an action with 400 and Clockify's message, and is not sent", async () => {
    const addon = defineAddon({
      ...base,
      components: { home: component.sidebar({ handler: page }) },
      actions: {
        add: action({
          uses: ["tags.create"],
          body: { name: "string" },
          handler: (ctx) => ctx.clockify.tags.create({ name: ctx.body.name }),
        }),
      },
    });
    const { emulator, call } = await emulate(addon);
    const add = (name: string) => call("/actions/add", { method: "POST", body: { name } });
    const sent = () => emulator.requests.length;
    const before = sent();
    expect(await add("x".repeat(101))).toMatchObject({
      status: 400,
      body: { error: "Tag name cannot be longer than 100." },
    });
    expect(sent()).toBe(before);
    expect((await add("x".repeat(100))).status).toBe(200);
    expect(sent()).toBe(before + 1);
  });
});
