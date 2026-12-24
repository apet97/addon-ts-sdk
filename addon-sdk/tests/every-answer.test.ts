import { describe, expect, it, onTestFinished } from "vitest";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import {
  dayWindow,
  defineAddon,
  entryHours,
  json,
  timeEntriesIn,
  type OutsideService,
} from "../src/define";
import { html } from "../src/ui/blocks";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { edgeWorkspace, everyAnswer, openTwin, type AnswerRequest } from "../src/testing";

/** As in the generated test: a Monday and the first day of a month. */
const DAY = "2026-06-01";
const HOUR = 3_600_000;

describe("edgeWorkspace", () => {
  it("has time off for half days and for hours, twice on one day", async () => {
    const clock = emulateAddon({
      manifest: { key: "off", baseUrl: "https://off.example", scopes: ["TIME_OFF_READ"] },
      ...edgeWorkspace(DAY),
      handler: () => new Response(),
    });
    onTestFinished(() => clock.close());
    const response = await clock.fetch(
      `${clock.url}/workspaces/${clock.workspaceId}/time-off/requests`,
      {
        method: "POST",
        headers: { "x-api-key": "local", "content-type": "application/json" },
        body: JSON.stringify({ statuses: ["APPROVED"], page: 1, pageSize: 50 }),
      },
    );
    const { requests } = (await response.json()) as {
      requests: {
        timeUnit: string;
        timeOffPeriod: { period: { start: string }; halfDayPeriod: string };
      }[];
    };
    expect(requests.map((row) => row.timeOffPeriod.halfDayPeriod).sort()).toEqual([
      "FIRST_HALF",
      "NOT_DEFINED",
      "NOT_DEFINED",
      "NOT_DEFINED",
      "SECOND_HALF",
    ]);
    const days = requests
      .filter(({ timeUnit }) => timeUnit === "HOURS")
      .map(({ timeOffPeriod: { period } }) =>
        // The day of a person 14 hours ahead.
        new Date(Date.parse(period.start) + 14 * HOUR).toISOString().slice(0, 10),
      );
    expect([days.length, new Set(days).size]).toEqual([3, 2]);
  });

  const { now, timeZone, seed } = edgeWorkspace(DAY);
  const starts = seed.entries.map(({ timeInterval }) => (timeInterval as { start: string }).start);
  const dayIn = (zone: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: zone, dateStyle: "short" }).format(new Date(now));

  it("is on the asked day in the morning too, when it is the day before in UTC", () => {
    const morning = edgeWorkspace(DAY, 8.5);
    const dayAt = (zone: string) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: zone, dateStyle: "short" }).format(
        new Date(morning.now),
      );
    expect([dayAt("UTC"), dayAt(timeZone)]).toEqual(["2026-05-31", DAY]);
    // The timer that runs has started, and the other entries are the same.
    const finished = ({ seed }: typeof morning) =>
      seed.entries.filter(({ timeInterval }) => timeInterval.end);
    const running = morning.seed.entries.filter(({ timeInterval }) => !timeInterval.end);
    expect(running).toHaveLength(1);
    expect(Date.parse(running[0]!.timeInterval.start)).toBeLessThan(Date.parse(morning.now));
    expect(finished(morning)).toEqual(finished(edgeWorkspace(DAY)));
  });

  it("is on the asked day, in UTC and in a zone far from it", () => {
    expect([dayIn("UTC"), dayIn(timeZone)]).toEqual([DAY, DAY]);
    // The difference is what makes a period in the wrong zone hold other entries.
    const local = new Date(new Date(now).toLocaleString("en-US", { timeZone }) + " UTC");
    expect((local.getTime() - Date.parse(now)) / HOUR).toBeGreaterThanOrEqual(12);
  });

  it.each([
    ["the day", "2026-06-01", "2026-06-02"],
    ["a week from Monday", "2026-06-01", "2026-06-08"],
    ["a week from Sunday", "2026-05-31", "2026-06-07"],
    ["the week before", "2026-05-25", "2026-06-01"],
    ["the month", "2026-06-01", "2026-07-01"],
    ["the month before", "2026-05-01", "2026-06-01"],
    ["the month with three days more on both sides", "2026-05-29", "2026-07-04"],
  ])("has an entry at both ends of %s, in both zones", (_, from, until) => {
    for (const day of [from, until]) {
      expect(starts).toContain(`${day}T00:00:00Z`);
      // Midnight in a zone 14 hours ahead.
      expect(starts).toContain(
        new Date(Date.parse(`${day}T00:00:00Z`) - 14 * HOUR).toISOString().replace(".000Z", "Z"),
      );
    }
  });

  it("has the running timer, breaks and time off on the day in both zones, and before now", () => {
    const special = seed.entries.filter(
      ({ type, timeInterval }) => type !== "REGULAR" || timeInterval.end === null,
    );
    expect(special.map(({ type }) => type).toSorted()).toEqual([
      "BREAK",
      "HOLIDAY",
      "REGULAR",
      "TIME_OFF",
    ]);
    for (const { timeInterval } of special) {
      const start = Date.parse(timeInterval.start);
      expect(start).toBeGreaterThan(Date.parse(`${DAY}T00:00:00Z`));
      expect(start).toBeLessThan(Date.parse(now));
    }
  });

  it("fits the entries of the owner on one page of 200", () => {
    const own = seed.entries.filter(({ userId }) => userId === "000000000000000000000002");
    expect(own.length).toBeLessThanOrEqual(200);
  });

  it("has an entry at the start of each day in a further zone, on both sides of a clock change", () => {
    const [day, zone] = ["2026-03-29", "Europe/Paris"];
    const more = edgeWorkspace(day, 18.5, [zone, "UTC"]);
    const starts = new Set(
      more.seed.entries.map(({ timeInterval: { start } }) => new Date(start).toISOString()),
    );
    for (const edge of ["2026-02-28", "2026-03-28", "2026-03-29", "2026-03-30", "2026-04-05"])
      expect(starts).toContain(dayWindow(edge, edge, zone).start);
    // The day of the change has 23 hours.
    expect(starts).toContain("2026-03-28T23:00:00.000Z");
    expect(starts).toContain("2026-03-29T22:00:00.000Z");
    // The entries of the owner stay as they are, and a zone that the workspace has already adds none.
    const own = ({ seed }: ReturnType<typeof edgeWorkspace>) =>
      seed.entries.filter(({ userId }) => userId === "000000000000000000000002");
    expect(own(more)).toEqual(own(edgeWorkspace(day)));
    expect(edgeWorkspace(day, 18.5, ["UTC"])).toEqual(edgeWorkspace(day));
  });

  it("has two people with entries and one without", () => {
    const people = new Set(seed.entries.map(({ userId }) => userId));
    expect(people.size).toBe(2);
    expect(seed.users.map(({ id }) => people.has(id))).toEqual([false]);
  });
});

/** The generator types the services of a project. */
type Services = Readonly<Record<string, OutsideService>>;

describe("everyAnswer", () => {
  const addon = defineAddon({
    key: "answers",
    name: "Answers",
    baseUrl: "https://answers.example",
    outside: {
      rates: {
        address: { url: "https://rates.example" },
        reads: ["the rate of a day"],
        answers: {
          "/rates": { day: "2026-01-31", rate: 1.5 },
          "/week": ["2026-01-30", "2026-01-31"],
        },
      },
    },
    store: "sqlite",
    components: (component) => ({
      page: component.sidebar({
        path: "/page",
        label: "Page",
        accessLevel: "EVERYONE",
        handler: () =>
          html`<h1>Total</h1>
            <p>${"4 hours"}</p>`,
      }),
      wrapped: component.widget({
        path: "/wrapped",
        label: "Wrapped",
        accessLevel: "EVERYONE",
        handler: () =>
          new Response("<p>Four hours\n        on Monday</p>\n<pre>first\nsecond</pre>", {
            headers: { "content-type": "text/html" },
          }),
      }),
      form: component.widget({
        path: "/form",
        label: "Form",
        accessLevel: "EVERYONE",
        handler: () =>
          html`<label>From <input name="from" type="date" value="${"2026-05-25"}" /></label>
            <input type="hidden" name="revision" value="${"7"}" />
            <label><input type="checkbox" name="all" value="yes" checked /> All</label>
            <label><input type="checkbox" name="none" value="yes" /> None</label>
            <input name="note" />
            <textarea name="text">${"One > two"}</textarea>
            <select name="unit">
              <option value="d">Days</option>
              <option value="w" selected>Weeks</option>
            </select>`,
      }),
    }),
    jobs: (job) => ({
      sweep: job({
        concurrency: "parallel",
        uses: ["tags.create"],
        async run(ctx) {
          await ctx.clockify.tags.create({ name: "Swept" });
          return { swept: true };
        },
      }),
    }),
    actions: (action) => ({
      hours: action({
        accessLevel: "EVERYONE",
        uses: ["timeEntries.listForUser"],
        async handler(ctx) {
          let hours = 0;
          const window = ctx.days(DAY, DAY, "UTC");
          for await (const entry of timeEntriesIn(ctx.clockify, window, {
            userId: ctx.userId,
            types: ["REGULAR"],
          }))
            hours += entryHours(entry);
          return json({ hours, body: ctx.body });
        },
      }),
      tag: action({
        uses: ["tags.create"],
        async handler(ctx) {
          await ctx.clockify.tags.create({ name: "Reviewed" });
          return json({
            id: crypto.randomUUID(),
            key: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
            link: "/workspaces/000000000000000000000001/timeEntries/list",
            text: "no-other-tag-was-changed-in-this-workspace",
            at: new Date().toISOString(),
            day: DAY,
          });
        },
      }),
      people: action({
        accessLevel: "ADMINS",
        uses: ["users.list"],
        async handler(ctx) {
          const people = await ctx.clockify.users.list({
            status: "ACTIVE",
            "page-size": 200,
            "include-roles": false,
          });
          return json(people.map(({ name }) => name));
        },
      }),
      later: action({
        async handler(ctx) {
          await ctx.jobs.start("sweep", { subjectId: ctx.userId });
          return json({ started: true });
        },
      }),
      rate: action({
        async handler(ctx) {
          const { path } = ctx.body as { path: string };
          return json(await (await (ctx.outside as Services).rates!.fetch(path)).json());
        },
      }),
      csv: action({
        accessLevel: "EVERYONE",
        handler: () =>
          new Response(`project,exported at,hours\nWebsite,${new Date().toISOString()},4\n`, {
            headers: { "content-type": "text/csv" },
          }),
      }),
      broken: action({
        handler: () => {
          throw new Error("no");
        },
      }),
    }),
  });

  const answers = (request: AnswerRequest, options?: { jobs: boolean }) =>
    everyAnswer(
      async (transport) => {
        const twin = await openTwin({
          addon,
          emulate: emulateAddon,
          emulator: { ...edgeWorkspace(DAY) },
          database: async () => {
            const db = createSqliteDatabase(":memory:");
            return { db, close: () => db.close() };
          },
          transport,
        });
        onTestFinished(() => twin.close());
        return twin;
      },
      request,
      options,
    );

  it("asks as the owner and as a member, with the IDs of records in the request", async () => {
    const { owner, member } = (await answers({
      method: "POST",
      path: "/actions/hours",
      body: { projectId: "{project}", note: "{other}" },
    })) as Record<string, { status: number; body: { hours: number; body: unknown } }>;
    expect(owner!.body.body).toEqual({
      projectId: "000000000000000000000a01",
      note: "{other}",
    });
    expect([owner!.status, member!.status]).toEqual([200, 200]);
    expect(owner!.body.hours).toBeGreaterThan(0);
    expect(member!.body.hours).not.toBe(owner!.body.hours);
  });

  it("answers a call of an outside service about one day with the example of that day", async () => {
    const asked = async (path: string) => {
      const { owner } = await answers({ method: "POST", path: "/actions/rate", body: { path } });
      return (owner as { body: unknown }).body;
    };
    expect(await asked("/rates?day=2026-06-01")).toEqual({ day: "2026-06-01", rate: 1.5 });
    // Without a day, or with a period, the example stays as it is.
    expect(await asked("/rates")).toEqual({ day: "2026-01-31", rate: 1.5 });
    expect(await asked("/rates?from=2026-06-01&to=2026-06-08")).toEqual({
      day: "2026-01-31",
      rate: 1.5,
    });
    expect(await asked("/week?day=2026-06-01")).toEqual(["2026-01-30", "2026-01-31"]);
  });

  it("holds what the add-on sends to Clockify and nothing that differs in the next run", async () => {
    const request = { method: "POST", path: "/actions/tag", body: {} } as const;
    const first = await answers(request);
    expect(first).toEqual(await answers(request));
    expect(first).toMatchObject({
      owner: {
        status: 200,
        body: {
          id: "~",
          key: "~",
          link: "/workspaces/000000000000000000000001/timeEntries/list",
          text: "no-other-tag-was-changed-in-this-workspace",
          at: "~now",
          day: DAY,
        },
        sent: ['POST /api/v1/workspaces/000000000000000000000001/tags {"name":"Reviewed"}'],
      },
      // Clockify lets no member create a tag.
      member: { status: 500 },
    });
  });

  it("has people whom the emulator lists by their status, one of them without entries", async () => {
    expect(await answers({ method: "POST", path: "/actions/people", body: {} })).toEqual({
      owner: { status: 200, body: expect.arrayContaining(["Idle User"]) },
      member: {
        status: 403,
        body: { error: "Only an owner or admin of the workspace can use this." },
      },
    });
  });

  it("waits for the jobs that the request starts, and holds what they send and how they end", async () => {
    const request = { method: "POST", path: "/actions/later", body: {} } as const;
    expect(await answers(request, { jobs: true })).toMatchObject({
      owner: {
        status: 200,
        body: { started: true },
        sent: ['POST /api/v1/workspaces/000000000000000000000001/tags {"name":"Swept"}'],
        jobs: ["succeeded"],
      },
    });
  });

  it("holds what the fields of a page are filled in with", async () => {
    const { owner } = (await answers({ method: "PAGE", path: "/form" })) as {
      owner: { body: string[] };
    };
    expect(owner.body).toEqual([
      "From [from: 2026-05-25]",
      "[all: yes] All",
      "None",
      "[text: One &gt; two]",
      "Days",
      "Weeks [selected]",
    ]);
  });

  it("holds a text with the time of the run between two commas", async () => {
    const { owner } = (await answers({ method: "POST", path: "/actions/csv", body: {} })) as {
      owner: { status: number };
    };
    expect(owner.status).toBe(200);
    expect(JSON.stringify(owner)).toContain("Website,~now,4");
  });

  it("holds the same lines however the source of a page is wrapped", async () => {
    const { owner } = (await answers({ method: "PAGE", path: "/wrapped" })) as {
      owner: { body: string[] };
    };
    expect(owner.body).toEqual(["Four hours on Monday", "first", "second"]);
  });

  it("holds the text of a page, and only the status of a failure", async () => {
    expect(await answers({ method: "PAGE", path: "/page" })).toMatchObject({
      owner: { status: 200, body: expect.arrayContaining(["Total", "4 hours"]) },
    });
    expect(await answers({ method: "POST", path: "/actions/broken", body: {} })).toEqual({
      owner: { status: 500 },
      member: { status: 500 },
    });
  });
});
