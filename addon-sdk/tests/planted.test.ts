import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { format } from "prettier";
import * as kit from "@apet97/clockify-addon-sdk/define";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  approveAddon,
  auditAddon,
  checkAddonReadiness,
  checkPlantedBugs,
  generateApprovedAddon,
  plantedLines,
  proposeAddon,
  startAddonRequest,
  verifyAddon,
  type PlantedReport,
} from "create-clockify-addon";
import {
  chooseSites,
  codeSites,
  plantSite,
  probeSites,
} from "../../create-clockify-addon/src/planted/sites.mjs";
import { helperBugs, helpersWithoutBug } from "../../create-clockify-addon/src/planted/helpers.mjs";
import { plantedVerdict } from "../../create-clockify-addon/src/planted/report.mjs";
import {
  commonIds,
  hiddenDifference,
  visibleDifference,
  withoutRandomIds,
} from "../../create-clockify-addon/src/planted/run.mjs";
import { steady } from "../../create-clockify-addon/src/planted/steady.mjs";
import { bundleAddon } from "../../create-clockify-addon/src/workflow.mjs";

const repository = resolve(import.meta.dirname, "../..");
const modules = join(repository, "node_modules");
const ts = createRequire(join(repository, "package.json"))(
  "typescript",
) as typeof import("typescript");
const runTimeoutMs = 300_000;
const define = "@apet97/clockify-addon-sdk/define";

const planted = (text: string) =>
  codeSites(ts, "src/a.ts", text).map((site) => ({
    line: site.line,
    kind: site.kind,
    text: plantSite(text, site),
  }));

describe("bugs in the add-on's own code", () => {
  it("moves a limit, turns a period around and makes a length 0", () => {
    expect(planted("export const a = (x: number, y: number) => x < y;")).toEqual([
      { line: 1, kind: "boundary", text: "export const a = (x: number, y: number) => x <= y;" },
    ]);
    expect(planted("\nconst before = Date.parse(start) - DAY;")).toEqual([
      { line: 2, kind: "direction", text: "\nconst before = Date.parse(start) + DAY;" },
    ]);
    expect(planted("const hours = Math.round((seconds / 3600) * 100) / 100;")).toEqual([
      {
        line: 1,
        kind: "zero",
        text: "const hours = (0 * (Math.round((seconds / 3600) * 100) / 100));",
      },
    ]);
  });

  it("leaves constants, text and arithmetic that is not about time alone", () => {
    for (const text of [
      "const WEEK = 7 * 24 * HOUR;",
      'const label = "day " + name;',
      "const label = `${day} ` + hours;",
      "const total = price * quantity;",
      "type Pair = Array<Array<number>>;",
    ])
      expect(planted(text), text).toEqual([]);
  });

  it("probes every place without changing a value, and says where the bug would have given another one", async () => {
    const text = `
      export const inside = (at: number, from: number, to: number) => at >= from && at < to;
      export const hours = (start: number, end: number) => (end - start) / 3_600_000;
    `;
    const sites = codeSites(ts, "src/a.ts", text);
    const runtime =
      "data:text/javascript," +
      encodeURIComponent(`export const seen = {};
        const run = { "<": (a, b) => a < b, ">=": (a, b) => a >= b, "-": (a, b) => a - b };
        export const either = (id, a, op, b) => { seen[id] = [a, op, b]; return run[op](a, b); };
        export const zero = (id, value) => { seen[id] = [value]; return value; };`);
    const { outputText } = ts.transpileModule(probeSites(text, sites, runtime), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    });
    const probed = (await import(
      /* @vite-ignore */ "data:text/javascript," + encodeURIComponent(outputText)
    )) as {
      inside(at: number, from: number, to: number): boolean;
      hours(start: number, end: number): number;
    };
    expect([probed.inside(5, 5, 7), probed.inside(7, 5, 7), probed.inside(4, 5, 7)]).toEqual([
      true,
      false,
      false,
    ]);
    expect(probed.hours(0, 7_200_000)).toBe(2);
    const { seen } = (await import(/* @vite-ignore */ runtime)) as {
      seen: Record<string, unknown[]>;
    };
    expect(Object.values(seen)).toEqual([[4, ">=", 5], [7, "<", 7], [7_200_000, "-", 0], [2]]);
  });

  it("tries at most the given number of places and takes them from every file", () => {
    const many = codeSites(
      ts,
      "src/a.ts",
      Array.from({ length: 40 }, (_, n) => `f(x${n} < y);`).join("\n"),
    );
    const other = codeSites(ts, "src/b.ts", "const late = now > end;\nconst more = x > y;");
    const chosen = chooseSites([...many, ...other], 20);
    expect(chosen).toHaveLength(20);
    expect(chosen.filter(({ file }) => file === "src/b.ts")).toHaveLength(2);
  });
});

describe("whether a bug has an effect", () => {
  const saw = (entries: Record<string, string[]>) =>
    new Map(Object.entries(entries).map(([what, bodies]) => [what, new Set(bodies)]));

  it("shows the first answer that differs with the bug", () => {
    const right = saw({ "GET /page answered 200": ['{"hours":3}'], other: ["a"] });
    const wrong = saw({ "GET /page answered 200": ['{"hours":0}'], other: ["a"] });
    expect(visibleDifference([right, right], [wrong, wrong])).toEqual({
      what: "GET /page answered 200",
      was: '{"hours":3}',
      is: '{"hours":0}',
    });
  });

  it("does not count an answer that differs from run to run without the bug", () => {
    const right = saw({ page: ["1"] });
    const wrongs = [saw({ page: ["3"] }), saw({ page: ["4"] })];
    expect(visibleDifference([right, saw({ page: ["2"] })], wrongs)).toBe(undefined);
    // Two runs side by side can agree by chance on what a third one shows differently.
    expect(visibleDifference([right, right, saw({ page: ["3"] })], wrongs)).toBe(undefined);
    // A difference that a second run with the bug does not repeat comes from the run, not from the bug.
    expect(visibleDifference([right, right], [saw({ page: ["3"] }), right])).toBe(undefined);
    const random = [right, saw({ page: ["2"] }), saw({ page: ["3"] })];
    expect(hiddenDifference(random, [saw({ page: ["4"] }), saw({ page: ["5"] })])).toEqual({
      what: "page",
      was: "1",
      is: "4",
    });
    // A page that the test reads until a job ends: the bug shows nothing new.
    const states = (...all: string[]) => saw({ page: all.map((one) => `<p>${one}</p><p>1</p>`) });
    const polled = [states("wait", "done"), states("done")];
    expect(hiddenDifference(polled, [states("wait"), saw({ page: ["<p>done</p>"] })])).toBe(
      undefined,
    );
  });

  it("does not count an ID that the emulator draws at random, and counts another wrong ID", () => {
    const [user, other, ...drawn] = [..."ab1234"].map((digit) => digit.repeat(24));
    const stored = (entry: string, person: string) =>
      saw({
        "INSERT INTO lengths": [`["${entry}","${person}",3600]`],
        [`GET /time-entries/${entry}`]: ["200"],
      });
    const compared = (person: string) => {
      const rights = [stored(drawn[0]!, user!), stored(drawn[1]!, user!)] as const;
      const known = commonIds(...rights);
      const wrongs = [stored(drawn[2]!, person), stored(drawn[3]!, person)];
      const [a, b, c, d] = [...rights, ...wrongs].map((seen) => withoutRandomIds(seen, known));
      return [visibleDifference([a!, b!], [c!, d!]), hiddenDifference([a!, b!], [c!, d!])];
    };
    expect(compared(user!)).toEqual([undefined, undefined]);
    expect(compared(other!)[0]).toMatchObject({ what: "INSERT INTO lengths" });
  });

  it("keeps how far a time is from the clock of the run, and hides only the reading itself", () => {
    const now = Date.parse("2026-12-22T10:00:01.250Z");
    const at = (ms: number) => steady(new Date(ms).toISOString(), now);
    // The clock of an emulator can be some minutes further in one run than in another.
    for (const distance of [0, -900_000, 86_400_000])
      expect(at(now + distance - 40)).toBe(at(now + distance - 130_000));
    expect(at(now - 900_000)).not.toBe(at(now + 900_000));
    expect(at(now - 86_400_000)).not.toBe(at(now + 86_400_000));
    // The last instant of a period, and the one of the week before.
    const last = Date.parse("2026-12-20T23:59:59.999Z");
    expect(at(last)).not.toBe(at(last - 7 * 86_400_000));
    expect(steady(`${last}`, now)).not.toBe(steady(`${last - 7 * 86_400_000}`, now));
    // The kit stores when Clockify signed a delivery, in seconds.
    const signed = (ms: number) => steady(`{"at":${Math.floor(ms / 1000)}}`, now);
    expect(signed(now)).toBe(signed(now - 130_000));
    expect(signed(now - 900_000)).not.toBe(signed(now + 900_000));
  });

  it("hides a random secret whatever it starts with", () => {
    const secret = "Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4Zm9vYmFyYmE";
    for (const first of ["", "-", "_", "+", "/"])
      expect(steady(`["${first}${secret}","MONDAY"]`, 0)).toBe('["~","MONDAY"]');
  });
});

describe("the list of helpers that get a bug", () => {
  it.each(Object.keys(helperBugs) as (keyof typeof helperBugs)[])(
    "holds each function of %s, or says why it gets none",
    async (module) => {
      const exported = Object.entries((await import(module)) as object)
        .filter(([, value]) => typeof value === "function")
        .map(([name]) => name);
      const listed = [
        ...Object.keys(helperBugs[module]),
        ...Object.keys(helpersWithoutBug[module]),
      ];
      expect(listed.toSorted()).toEqual(exported.toSorted());
    },
  );

  const NEW_YORK = "America/New_York";
  const night = (day: number) => ({
    timeInterval: { start: `2026-12-0${day}T22:00:00Z`, end: `2026-12-0${day + 1}T06:00:00Z` },
  });
  const HOURS = 3_600_000;
  const piece = (occurrence: string) => ({ occurrence, day: "2026-12-05", entry: "1 h" });
  const manager = (id: string, role: string) => ({
    id,
    name: id,
    email: "",
    roles: [{ role, entities: [{ id: "managed", source: null }] }],
  });
  const clockify = {
    users: {
      list: async () =>
        ["ana", "bo"].flatMap((id) => [
          manager(`${id} project`, "PROJECT_MANAGER"),
          manager(`${id} team`, "TEAM_MANAGER"),
        ]),
      getCurrentUser: async () => ({ settings: { timeZone: NEW_YORK, weekStart: "SUNDAY" } }),
    },
  };
  const answered: readonly [
    helper: keyof (typeof helperBugs)[typeof define],
    bug: string,
    ask: (helper: never) => unknown,
    right: unknown,
    wrong: unknown,
  ][] = [
    [
      "clockHourIn",
      "day",
      (ask: typeof kit.clockHourIn) => ask("2026-12-05", 9, NEW_YORK),
      "2026-12-05T14:00:00.000Z",
      "2026-12-04T14:00:00.000Z",
    ],
    [
      "clockHourIn",
      "utc",
      (ask: typeof kit.clockHourIn) => ask("2026-12-05", 9, NEW_YORK),
      "2026-12-05T14:00:00.000Z",
      "2026-12-05T09:00:00.000Z",
    ],
    [
      "parseTime",
      "utc",
      (ask: typeof kit.parseTime) => ask("2026-12-05 09:00", NEW_YORK),
      { time: Date.parse("2026-12-05T14:00:00Z"), skipped: false },
      { time: Date.parse("2026-12-05T09:00:00Z"), skipped: false },
    ],
    [
      "parseCsv",
      "page",
      (ask: typeof kit.parseCsv) => ask("name\r\nAna\r\nBo\r\n"),
      { ok: true, records: [["name"], ["Ana"], ["Bo"]] },
      { ok: true, records: [["name"], ["Ana"]] },
    ],
    [
      "viewerCalendar",
      "utc",
      (ask: typeof kit.viewerCalendar) => ask(clockify, {}),
      { timeZone: NEW_YORK, weekStart: "SUNDAY" },
      { timeZone: "UTC", weekStart: "SUNDAY" },
    ],
    [
      "workedDays",
      "utc",
      // An iterable can be read only once.
      (ask: typeof kit.workedDays) => ask([night(4)].values(), NEW_YORK),
      new Map([["2026-12-04", 7 * HOURS]]).set("2026-12-05", HOURS),
      new Map([["2026-12-04", 2 * HOURS]]).set("2026-12-05", 6 * HOURS),
    ],
    [
      "workedDays",
      "page",
      (ask: typeof kit.workedDays) => ask([night(4)], "UTC"),
      new Map([["2026-12-04", 2 * HOURS]]).set("2026-12-05", 6 * HOURS),
      new Map([["2026-12-04", 2 * HOURS]]),
    ],
    [
      "workShifts",
      "page",
      (ask: typeof kit.workShifts) =>
        ask([night(4), night(6)], { longestPause: 1 }).map(({ start }) => start),
      ["2026-12-04T22:00:00.000Z", "2026-12-06T22:00:00.000Z"],
      ["2026-12-04T22:00:00.000Z"],
    ],
    [
      "planImport",
      "page",
      (ask: typeof kit.planImport) =>
        ask({
          window: { from: "2026-12-01", to: "2026-12-31" },
          source: [piece("standup"), piece("review")],
          stored: [],
          current: new Map(),
          fingerprint: (entry) => entry,
        }).create.map(({ occurrence }) => occurrence),
      ["standup", "review"],
      ["standup"],
    ],
    [
      "forEachRecord",
      "page",
      async (ask: typeof kit.forEachRecord) => {
        const done: string[] = [];
        await ask(["ana", "bo"], async (name) => done.push(name));
        return done;
      },
      ["ana", "bo"],
      ["ana"],
    ],
    [
      "projectManagers",
      "page",
      async (ask: typeof kit.projectManagers) =>
        (await ask(clockify))("managed").people.map(({ id }) => id),
      ["ana project", "bo project"],
      ["ana project"],
    ],
    [
      "teamManagers",
      "page",
      async (ask: typeof kit.teamManagers) =>
        (await (await ask(clockify as never))("managed")).people.map(({ id }) => id),
      ["ana team", "bo team"],
      ["ana team"],
    ],
    [
      "projectNames",
      "page",
      (ask: typeof kit.projectNames) =>
        ask({
          projects: { list: async () => ["a", "b"].map((id) => ({ id, name: id })) },
        } as never),
      new Map([["a", "a"]]).set("b", "b"),
      new Map([["a", "a"]]),
    ],
  ];
  it.each(answered)("plants a bug in %s: %s", async (name, bug, ask, right, wrong) => {
    const real = kit[name];
    expect(await ask(real as never)).toEqual(right);
    const planted = await runtimeWith({ helper: name, bug });
    expect(await ask(planted.helper(name, real) as never)).toEqual(wrong);
    expect(await ask(planted.helper("dayWindow", real) as never)).toEqual(right);
  });

  it("plants each bug that it lists for these helpers", () => {
    const tried = answered.map(([name, bug]) => `${name} ${bug}`);
    const before = ["dayWindow", "timeEntriesIn", "listAll", "userNames"];
    const lengths = ["entryHours", "entryMilliseconds", "billableAmount"];
    const listed = Object.entries(helperBugs[define])
      .filter(([name]) => ![...before, ...lengths].includes(name))
      .flatMap(([name, bugs]) => bugs.map((bug) => `${name} ${bug}`));
    expect(tried.toSorted()).toEqual(listed.toSorted());
  });

  it("loses the deletes that a projection receives", async () => {
    const { watchedAddon } = await runtimeWith({ helper: "defineAddon", bug: "deletes" });
    const entries = kit.defineProjection({ name: "entries", source: "timeEntries", running: true });
    /** The entries that the add-on still has when Clockify has none. */
    const left = async (define: typeof kit.defineAddon) => {
      const addon = define({
        key: "projected",
        name: "Projected",
        baseUrl: "https://projected.example",
        store: "sqlite",
        projections: [entries],
      });
      const db = createSqliteDatabase(":memory:");
      onTestFinished(() => db.close());
      const { manifest } = await addon.compile();
      const twin = emulateAddon({
        manifest,
        role: "owner",
        handler: (request) => app.fetchHandler(request),
      });
      onTestFinished(() => twin.close());
      const app = await addon.instantiate({
        parentOrigin: "https://app.clockify.me",
        publicKey: twin.publicKeyPem,
        fetch: twin.fetch,
        db,
      });
      onTestFinished(() => app.shutdown());
      expect((await twin.sendLifecycle("INSTALLED")).ok).toBe(true);
      const user = twin.asUser(twin.userId, { settings: twin.settings, scope: twin.scope });
      const ask = async (method: string, path = "", body?: string) => {
        const response = await user.fetch(
          new Request(`${twin.url}/workspaces/${twin.workspaceId}/time-entries${path}`, {
            method,
            headers: { "x-api-key": "local", "content-type": "application/json" },
            ...(body && { body }),
          }),
        );
        expect(response.ok).toBe(true);
        await twin.advance(1_000);
        return response;
      };
      const saved = await ask("POST", "", JSON.stringify({ start: "2026-03-02T09:00:00Z" }));
      const { id } = (await saved.json()) as { id: string };
      const read = async () => (await entries.rows({ db, workspaceId: twin.workspaceId })).length;
      expect(await read()).toBe(1);
      await ask("DELETE", `/${id}`);
      return read();
    };
    expect(await left(kit.defineAddon)).toBe(0);
    expect(await left(watchedAddon(kit.defineAddon, kit.redefineAddon))).toBe(1);
  });
});

type Planted = {
  helper(name: string, real: unknown): unknown;
  watchedAddon(
    define: typeof kit.defineAddon,
    redefine: typeof kit.redefineAddon,
  ): typeof kit.defineAddon;
};
/** The runtime that a copy of an add-on gets, with this bug. */
async function runtimeWith(bug: { readonly helper: string; readonly bug: string }) {
  const folder = await mkdtemp(join(tmpdir(), "planted-runtime-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  for (const name of ["runtime.mjs", "steady.mjs"])
    await cp(join(repository, "create-clockify-addon/src/planted", name), join(folder, name));
  await writeFile(join(folder, "bug.json"), JSON.stringify(bug));
  return (await import(/* @vite-ignore */ join(folder, "runtime.mjs"))) as Planted;
}

// The add-on of the audit of 2026-12-21: one view that returns the hours of last week, and one invariant that is
// satisfied with "answers 200 and returns a list".
const spec = {
  specVersion: 2,
  key: "under-hours",
  name: "Under hours",
  description: "Shows who logged less than the expected hours last week.",
  runtime: "node",
  store: "sqlite",
  components: {
    hours: {
      type: "sidebar",
      label: "Under hours",
      accessLevel: "ADMINS",
      views: {
        lastWeek: {
          path: "/api/last-week",
          uses: ["users.list", "timeEntries.listForUser"],
        },
      },
    },
  },
  // checkInvariants watches the jobs of an add-on. The planted check has to see such an add-on as well.
  jobs: { hourly: { every: "hour" } },
  // What the handler below does. An approval needs an answer to each question that the spec raises.
  decisions: {
    "period.timeZone": { choice: "fixed", by: "answered" },
    "period.weekStart": { choice: "monday", by: "answered" },
    "period.runningTimers": { choice: "skipped", by: "answered" },
    "period.entryTypes": { choice: "all", by: "answered" },
    "people.viewers": { choice: "admins", by: "answered" },
    "people.inactiveUsers": { choice: "included", by: "answered" },
  },
};
const handler = `import { json, timeEntriesIn } from "@apet97/clockify-addon-sdk/define";
import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

const DAY = 86_400_000;
const WEEK = { timeZone: "UTC", period: "week", weekStart: "MONDAY" } as const;

const handler: ViewHandler<"components.hours.views.lastWeek"> = async (ctx) => {
  const thisWeek = localPeriod(dayIn(ctx.now(), "UTC"), WEEK);
  // raw-day-hour: each day has 24 hours in UTC.
  const week = localPeriod(dayIn(Date.parse(thisWeek.start) - DAY, "UTC"), WEEK);
  // first-page: the workspace of this test has fewer than 200 people.
  const people = await ctx.clockify.users.list({ "include-roles": false, status: "ALL", "page-size": 200 });
  const lengths = new Map<string, number>();
  let longest = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, week, { types: "all", userIds: people.map(({ id }) => id) })) {
    const seconds = (Date.parse(entry.timeInterval.end ?? "") - Date.parse(entry.timeInterval.start)) / 1000;
    longest = seconds > longest ? seconds : longest;
    lengths.set(entry.userId, (lengths.get(entry.userId) ?? 0) + seconds);
  }
  return json({
    from: week.from,
    longest,
    users: people.map(({ id }) => ({ userId: id, hours: (lengths.get(id) ?? 0) / 3600 })),
  });
};
export default handler;
`;
const idleJob = `import type { JobHandler } from "../generated/handlers.js";
const handler: JobHandler<"jobs.hourly"> = () => Promise.resolve();
export default handler;
`;
const lazyInvariants = `import { defineInvariants, type InvariantWorld } from "@apet97/clockify-addon-sdk/testing";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Monday 00:00 UTC of the week before the one that holds \`now\`, worked out without the add-on. */
const lastMonday = (now: number) => {
  const day = Math.floor(now / DAY);
  return (day - ((day + 3) % 7) - 7) * DAY;
};
async function save(world: InvariantWorld, userId: string, start: number, hours: number) {
  const response = await world.userFetch(userId)(
    new Request(\`\${world.clock.url}/workspaces/\${world.workspaceId}/time-entries\`, {
      method: "POST",
      headers: { "x-api-key": "local", "content-type": "application/json" },
      body: JSON.stringify({
        start: new Date(start).toISOString(),
        end: new Date(start + hours * HOUR).toISOString(),
        description: "Support",
      }),
    }),
  );
  if (!response.ok) throw new Error(\`The save returned \${response.status}.\`);
}

export const invariants = defineInvariants({
  runs: 6,
  length: 2,
  async setup(world) {
    const [first, second] = (world.clock.state.users as { id: string }[]).map(({ id }) => id);
    const monday = lastMonday(world.now());
    await save(world, first!, monday, 3);
    await save(world, first!, monday + 2 * DAY, 1);
    await save(world, second!, monday + 6 * DAY + 22 * HOUR, 1);
    await save(world, second!, monday - HOUR, 1);
    await save(world, second!, monday + 7 * DAY, 2);
  },
  invariants: [
    {
      name: "the view answers 200 and returns a list",
      async check(world) {
        const response = await world.clock.sendFromComponent("/api/last-week", { method: "GET" });
        if (response.status !== 200) return \`The view answered \${response.status}.\`;
        const body = (await response.json()) as { users?: unknown };
        if (!Array.isArray(body.users)) return "The view returned no list.";
        world.compared(1, "an answer of the view");
        /* the strong check */
      },
    },
  ],
  steps: [{ name: "time passes", run: (world) => world.advance(1_000) }],
});
`;
const strongCheck = `
        const users = body.users as { userId: string; hours: number }[];
        const monday = lastMonday(world.now());
        const entries = world.clock.state.entries as unknown as {
          userId: string;
          timeInterval: { start: string; end: string | null };
        }[];
        const seconds = (userId: string) =>
          entries.flatMap((entry) => {
            const { start, end } = entry.timeInterval;
            const at = Date.parse(start);
            return entry.userId === userId && end && at >= monday && at < monday + 7 * DAY
              ? [(Date.parse(end) - at) / 1000]
              : [];
          });
        const right = {
          from: new Date(monday).toISOString().slice(0, 10),
          longest: Math.max(...users.flatMap(({ userId }) => seconds(userId))),
          users: users.map(({ userId }) => ({
            userId,
            hours: seconds(userId).reduce((sum, length) => sum + length, 0) / 3600,
          })),
        };
        const shown = JSON.stringify(body);
        if (shown !== JSON.stringify(right)) return \`The view shows \${shown}.\`;
`;

describe("the audit's lazy invariant", { timeout: runTimeoutMs }, () => {
  let directory: string;
  let report: PlantedReport;
  const writeInvariants = async (text: string) => {
    await writeFile(join(directory, "workflow/invariants.ts"), text);
    await proposeAddon({ directory });
    await approveAddon({ directory, by: "the test", unattended: true });
  };

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "planted-"));
    await startAddonRequest({
      directory,
      request: "Show who logged under their expected hours last week.",
    });
    await symlink(modules, join(directory, "node_modules"), "dir");
    await writeFile(join(directory, "addon.spec.json"), JSON.stringify(spec));
    await writeInvariants(lazyInvariants);
    await generateApprovedAddon({ directory });
    await writeFile(
      join(directory, "src/handlers/components.hours.views.lastWeek.ts"),
      await format(handler, { parser: "typescript" }),
    );
    await writeFile(join(directory, "src/handlers/jobs.hourly.ts"), idleJob);
    report = await checkPlantedBugs({ directory });
  }, runTimeoutMs);
  afterAll(() => rm(directory, { recursive: true, force: true }));

  const missed = (from: PlantedReport, bug: RegExp) =>
    from.missed.filter((item) => bug.test(item.bug));

  it("is reported for hours that are always 0, with the place and the hours that somebody would see", () => {
    expect(report.ok).toBe(false);
    const [zero] = missed(report, /3600` is always 0/);
    expect(zero.places).toEqual(["src/handlers/components.hours.views.lastWeek.ts:39"]);
    expect(zero.difference?.what).toBe("GET /api/last-week answered 200");
    expect(zero.difference?.is).toContain('"hours":0');
    expect(plantedLines(report).join("\n")).toMatch(
      /^warning E_PLANTED_BUG src\/handlers\/components\.hours\.views\.lastWeek\.ts:39: .* is always 0\. With it, GET \/api\/last-week answered 200: .* Compare the number with one that the test works out itself\.$/m,
    );
  });

  it("is reported for the wrong week, in the kit's helper and in the add-on's own arithmetic", () => {
    expect(missed(report, /^timeEntriesIn reads the period one week early/)).toHaveLength(1);
    expect(missed(report, /^`Date\.parse\(thisWeek\.start\) - DAY` is/)).toHaveLength(1);
  });

  it("is reported for an entry at the very end of the week, which only the world of the invariants has", () => {
    expect(
      missed(report, /^timeEntriesIn takes an entry that starts exactly when the period ends/),
    ).toMatchObject([{ difference: { what: "GET /api/last-week answered 200" } }]);
  });

  it("is not reported for a change that nobody can see", () => {
    // \`seconds >= longest ? seconds : longest\` gives the same number for every pair.
    expect(missed(report, /seconds > longest/)).toEqual([]);
    expect(report.unseen.map(({ bug }) => bug)).toContainEqual(
      expect.stringContaining("`seconds > longest` is `seconds >= longest`"),
    );
  });

  it("tries only the helper bugs that the add-on's code can meet", () => {
    const tried = [...report.missed, ...report.unseen].map(({ bug }) => bug).join("\n");
    // The week is read in UTC on purpose, and the add-on calls neither listAll nor startOfDayIn.
    expect(tried).not.toMatch(/localPeriod reads the period in UTC|listAll|startOfDayIn/);
    expect(codeBugs(report)).toBeLessThanOrEqual(20);
  });

  it("makes --ready and the workflow's verify fail, while npm run verify only warns", async () => {
    const [ready, verified] = await Promise.all([
      checkAddonReadiness({ directory, audit: false }),
      verifyAddon({ directory, offline: false }),
    ]);
    const check = ready.checks.find(({ id }) => id === "planted");
    expect(check?.status).toBe("fail");
    expect(check?.message).toContain("timeEntriesIn reads the period one week early");
    expect(ready.ready).toBe(false);
    const scripts = verified.checks.find(({ id }) => id === "verify");
    expect(scripts?.ok, scripts?.message).toBe(true);
    expect(verified.checks.find(({ id }) => id === "planted")).toMatchObject({
      ok: false,
      message: expect.stringContaining("timeEntriesIn reads the period one week early") as string,
    });
    expect(verified.ok).toBe(false);
  });

  it("leaves no copy behind", async () => {
    expect((await readdir(directory)).filter((name) => name.startsWith(".planted"))).toEqual([]);
  });

  it("is quiet about those bugs once the invariant compares the hours, also in the workflow's verify", async () => {
    await writeInvariants(lazyInvariants.replace("/* the strong check */", strongCheck));
    // That verify runs the invariants itself, and sets this so that the project's own test of them skips.
    vi.stubEnv("CLOCKIFY_WORKFLOW_RUNS_INVARIANTS", "1");
    onTestFinished(() => void vi.unstubAllEnvs());
    const strong = await checkPlantedBugs({ directory });
    expect(missed(strong, /always 0|one (?:day|week) early|Date\.parse|end of the list/)).toEqual(
      [],
    );
    expect(strong.noticed).toBeGreaterThan(report.noticed);
  });
});

/** A project with these files and no add-on: its tests call src directly. */
async function project(files: Record<string, string>) {
  const directory = await mkdtemp(join(tmpdir(), "planted-small-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const all: Record<string, string> = {
    "package.json": JSON.stringify({ type: "module", scripts: {} }),
    "addon.spec.json": "{}",
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        lib: ["ES2022"],
        types: ["node"],
        strict: true,
        skipLibCheck: true,
      },
      include: ["src/**/*.ts"],
    }),
    ...files,
  };
  for (const [name, text] of Object.entries(all)) {
    await mkdir(dirname(join(directory, name)), { recursive: true });
    await writeFile(join(directory, name), text);
  }
  await symlink(modules, join(directory, "node_modules"), "dir");
  return directory;
}
const declaredList = (...pairs: [from: string, to: string][]) =>
  JSON.stringify(pairs.map(([from, to]) => ({ bug: `bug ${to}`, file: "src/a.ts", from, to })));
const testFile = (body: string) =>
  `import assert from "node:assert/strict";\nimport { test } from "node:test";\n${body}`;

/** The number of bugs in the add-on's own code that a report names. */
const codeBugs = (report: PlantedReport) =>
  [...report.missed, ...report.unseen].filter(({ kind }) => kind === "code").length;

describe("which tests and bugs count", { timeout: runTimeoutMs }, () => {
  it("does not count a failure that comes from another run beside it, and names what no test notices", async () => {
    const ticks = join(await mkdtemp(join(tmpdir(), "planted-ticks-")), "ticks");
    onTestFinished(() => rm(dirname(ticks), { recursive: true, force: true }));
    const source = `import { dayIn } from "@apet97/clockify115-sdk/dates";
export const long = (seconds: number) => seconds > 28_800;
export const unused = (day: number) => day < 5;
export const today = () => dayIn("2026-12-22T03:00:00Z", "America/New_York");
export const label = (day: string) => "day " + day;
export const one = 1;
export const two = 2;
export const three = 3;
`;
    const directory = await project({
      "src/a.ts": source,
      // Another process on this port, such as the same test in the next copy, makes it fail.
      "tests/port.test.ts": testFile(`import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
test("listens", async () => {
  const server = createServer();
  await new Promise<void>((done, failed) => server.once("error", failed).listen(48731, "127.0.0.1", done));
  await delay(1_500);
  server.close();
});`),
      "tests/lazy.test.ts": testFile(`import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import * as a from "../src/a.js";
test("calls the code and checks nothing", () => {
  assert.ok(a.long(40_000));
  a.label("one");
  const child = execFileSync(process.execPath, ["-p", "Date.now()"], { encoding: "utf8" });
  appendFileSync(${JSON.stringify(ticks)}, Date.now() + "\\n" + child);
});`),
      "tests/source.test.ts": testFile(`import { readFileSync } from "node:fs";
test("reads src", () => assert.match(readFileSync("src/a.ts", "utf8"), /"@apet97\\/clockify115-sdk/));`),
      "tests/planted.json": declaredList(
        ["one = 1", "one = 9"],
        ["two = 2", "two = 9"],
        ["three = 3", "three = 9"],
      ),
    });
    const report = await checkPlantedBugs({ directory });
    expect(report.noticed).toBe(0);
    expect(report.skipped.map(({ test, unstable }) => [test, unstable]).toSorted()).toEqual([
      ["tests/port.test.ts", true],
      ["tests/source.test.ts", undefined],
    ]);
    expect(report.missed.map(({ bug, why }) => `${bug} ${why ?? ""}`.trim()).toSorted()).toEqual([
      "bug one = 9",
      "bug three = 9",
      "bug two = 9",
      "dayIn reads the period in UTC instead of the right time zone. No test runs this code.",
      "dayIn reads the period one day early. No test runs this code.",
    ]);
    expect(report.untested).toEqual([{ place: "src/a.ts:2", code: "seconds > 28_800" }]);
    expect(report.unreached).toEqual([{ place: "src/a.ts:3", code: "day < 5" }]);
    const lines = plantedLines(report).join("\n");
    expect(lines).toMatch(
      /^warning E_PLANTED_TEST tests\/port\.test\.ts does not give the same result/m,
    );
    expect(lines).toMatch(
      /^warning E_PLANTED_TEST tests\/source\.test\.ts fails in an unchanged copy .* It failed in "reads src"/m,
    );
    expect(lines).toMatch(/^note No test has a value exactly on these limits.*src\/a\.ts:2 `/m);
    expect(lines).toMatch(/^note No test runs these comparisons.*src\/a\.ts:3 `/m);
    // Every process, a child of a test included, starts at the same time of the clock.
    const read = (await readFile(ticks, "utf8")).trim().split("\n").map(Number);
    expect(read.length).toBeGreaterThan(8);
    expect(Math.max(...read) - Math.min(...read)).toBeLessThan(5_000);
    expect(Math.min(...read) % 60_000).toBeLessThan(10_000);
  });

  it("plants a helper bug for each file that imports it, however it does, and not for UTC on purpose", async () => {
    const week = (zone: string) => `{ timeZone: ${zone}, period: "week", weekStart: "MONDAY" }`;
    const directory = await project({
      "src/checked.ts": `import { localPeriod } from "@apet97/clockify115-sdk/dates";
export const checked = (day: string) => localPeriod(day, ${week('"Asia/Tokyo"')}).start;
`,
      "src/unchecked.ts": `import * as dates from "@apet97/clockify115-sdk/dates";
export const unchecked = (day: string) => dates.localPeriod(day, ${week('"Asia/Tokyo"')}).start;
`,
      "src/utc.ts": `import { localPeriod, startOfDayIn } from "./dates.js";
const zone = { timeZone: "UTC" };
export const inline = (day: string) => localPeriod(day, ${week('"UTC"')}).from;
export const spread = (day: string) => localPeriod(day, { ...zone }).from;
export const valid = (timeZone: string) => {
  startOfDayIn("2000-01-01", timeZone);
};
`,
      "src/dates.ts": 'export * from "@apet97/clockify115-sdk/dates";\n',
      "tests/a.test.ts": testFile(`import { checked } from "../src/checked.js";
import { unchecked } from "../src/unchecked.js";
import { inline, spread, valid } from "../src/utc.js";
test("one of two callers", () => {
  assert.equal(checked("2026-12-22"), "2026-12-20T15:00:00.000Z");
  unchecked("2026-12-22");
  inline("2026-12-22");
  spread("2026-12-22");
  valid("Asia/Tokyo");
});`),
    });
    const report = await checkPlantedBugs({ directory });
    expect(report.missed).toEqual([]);
    expect(report.noticed).toBe(3);
    expect(report.unseen.map(({ places, bug }) => `${places.join()} ${bug}`).toSorted()).toEqual([
      "src/unchecked.ts:2 localPeriod reads the period in UTC instead of the right time zone.",
      "src/unchecked.ts:2 localPeriod reads the period one day early.",
      "src/unchecked.ts:2 localPeriod reads the period one week early.",
      "src/utc.ts:3,src/utc.ts:4 localPeriod reads the period one day early.",
      "src/utc.ts:3,src/utc.ts:4 localPeriod reads the period one week early.",
    ]);
  });

  it("changes only what the bug is about: the kit's reader keeps its options, and one user is not another", async () => {
    const directory = await project({
      "src/a.ts": `import { timeEntriesIn } from "@apet97/clockify-addon-sdk/define";
type Client = Parameters<typeof timeEntriesIn>[0];
const window = { start: "2026-12-21T00:00:00.000Z", end: "2026-12-28T00:00:00.000Z" };
export async function ids(client: Client) {
  const found: (string | undefined)[] = [];
  for await (const entry of timeEntriesIn(client, window, { types: "all", userIds: ["u1"] })) found.push(entry.id);
  return found;
}
`,
      "tests/a.test.ts": testFile(`import { ids } from "../src/a.js";
const timeInterval = { start: "2026-12-22T10:00:00Z", end: "2026-12-22T11:00:00Z" };
const listForUser = ({ userId }: { userId: string }) =>
  Promise.resolve(userId === "u1" ? [{ id: "1", timeInterval }, { id: "2", timeInterval }] : []);
test("two entries", async () => assert.equal((await ids({ timeEntries: { listForUser } } as never)).length, 2));`),
    });
    const report = await checkPlantedBugs({ directory });
    expect(report.missed.map(({ bug, why }) => `${bug} ${why ?? ""}`)).toContain(
      "timeEntriesIn reads another user's entries. No test has a second user, whom the add-on also meets, with entries in the period.",
    );

    // The runtime of the copies, with a reader that has an option it does not know.
    const { helper } = await runtimeWith({ helper: "timeEntriesIn", bug: "week" });
    const asked: unknown[] = [];

    const real = async function* (...args: unknown[]) {
      asked.push(args[2]);
      yield {};
    };
    const window = { start: "2026-12-21T00:00:00.000Z", end: "2026-12-28T00:00:00.000Z" };
    const reader = helper("timeEntriesIn", real) as (...args: unknown[]) => AsyncIterable<unknown>;
    const read = reader({ timeEntries: {} }, window, {
      userId: "u1",
      types: ["REGULAR"],
    });
    for await (const entry of read) expect(entry).toEqual({});
    expect(asked).toEqual([
      { types: ["REGULAR"], userId: undefined, userIds: ["u1"], running: false },
    ]);
  });

  const quiet = {
    "src/a.ts": `export const longest = (all: number[]) => {
  let most = 0;
  for (const seconds of all) most = seconds > most ? seconds : most;
  return most;
};
`,
    "tests/a.test.ts": testFile(`import { longest } from "../src/a.js";
test("the longest", () => assert.equal(longest([5, 5, 3]), 5));`),
  };

  it("fails when no bug at all was noticed", async () => {
    const report = await checkPlantedBugs({ directory: await project(quiet) });
    expect([report.tried, report.noticed, report.missed, report.ok]).toEqual([1, 0, [], false]);
    const lines = plantedLines(report);
    expect(lines[0]).toMatch(/^warning E_PLANTED_NONE No test .* any of the 1 planted bugs/);
    expect(plantedVerdict(lines.join("\n"))?.ok).toBe(false);
  });

  it("notices a failed test whose long report arrives in one piece", async () => {
    const directory = await project({
      "src/a.ts": "export const long = (seconds: number) => seconds > 28_800;\n",
      "tests/a.test.ts": testFile(`import { writeSync } from "node:fs";
import { long } from "../src/a.js";
if (long(28_800)) {
  writeSync(1, "not ok 1 - the limit itself is not long\\n" + "# a long report\\n".repeat(2_500));
  process.exit(1);
}
test("the limit itself is not long", () => assert.ok(true));`),
    });
    expect(await checkPlantedBugs({ directory })).toMatchObject({
      tried: 1,
      noticed: 1,
      unseen: [],
    });
  });

  it("names the places after the first 20, where it tries no bug", async () => {
    const directory = await project({
      "src/a.ts": Array.from(
        { length: 21 },
        (_, n) => `export const f${n} = (count: number) => count < ${n};\n`,
      ).join(""),
      "tests/a.test.ts": testFile(`import * as all from "../src/a.js";
test("each limit", () => {
  for (const [name, below] of Object.entries(all)) assert.equal(below(Number(name.slice(1))), false);
});`),
    });
    const report = await checkPlantedBugs({ directory });
    expect([report.tried, report.noticed]).toEqual([20, 20]);
    expect(report.untried).toEqual([{ place: "src/a.ts:21", code: "count < 20" }]);
    expect(plantedLines(report).join("\n")).toMatch(/^note No bug was tried here.*src\/a\.ts:21/m);
  });

  it("ends at the time limit without a failure, and says how many bugs it tried", async () => {
    const directory = await project({
      ...quiet,
      "tests/slow.test.ts": testFile(
        'test("slow", () => new Promise((done) => setTimeout(done, 20_000)));',
      ),
    });
    const report = await checkPlantedBugs({ directory, within: 5 });
    expect(report).toMatchObject({ ok: true, planned: 1, tried: 0, missed: [], skipped: [] });
    expect(report.ms).toBeLessThan(15_000);
    const lines = plantedLines(report);
    expect(lines.join("\n")).not.toContain("warning");
    expect(lines.at(-1)).toMatch(/^Planted bugs: 0 of 1 tried, 0 noticed/);
    // The workflow does not take such a run as an answer.
    expect(plantedVerdict(lines.join("\n"))).toBe(undefined);
    expect((await readdir(directory)).filter((name) => name.startsWith(".planted"))).toEqual([]);
  });

  it("has no time limit in the workflow's verify, which would try every bug again after it", async () => {
    const directory = await project(quiet);
    const creator = join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs");
    const summary = (inWorkflow?: string) =>
      spawnSync(process.execPath, [creator, directory, "--planted", "--within", "0.001"], {
        encoding: "utf8",
        env: { ...process.env, CLOCKIFY_WORKFLOW_RUNS_INVARIANTS: inWorkflow },
      })
        .stdout.trim()
        .split("\n")
        .at(-1);
    expect(summary()).toMatch(/^Planted bugs: 0 of 1 tried/);
    expect(summary("1")).toMatch(/^Planted bugs: 1 tried/);
  });

  it("says when changing test data hides the effect of a bug", () => {
    const report: PlantedReport = {
      directory: ".",
      ok: false,
      planned: 2,
      tried: 2,
      noticed: 1,
      missed: [],
      undecided: [
        {
          kind: "code",
          places: ["src/a.ts:1"],
          bug: "`a / 3600` is always 0.",
          check: "",
          difference: { what: "GET /hours answered 200", was: "1.02", is: "0" },
        },
      ],
      unseen: [],
      untested: [],
      unreached: [],
      untried: [],
      skipped: [],
      ms: 0,
    };
    const lines = plantedLines(report);
    expect(lines[0]).toMatch(
      /^warning E_PLANTED_UNSTABLE src\/a\.ts:1: .* GET \/hours answered 200 gives "0" or "1\.02"\. Give the test fixed data\.$/,
    );
    expect(plantedVerdict(lines.join("\n"))?.ok).toBe(false);
  });
});

describe("a lazy add-on that shows nothing", { timeout: runTimeoutMs }, () => {
  it("fails the audit for what it stores with ctx.storage, for a period's last instant and for lost deletes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "planted-stored-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    await startAddonRequest({ directory, request: "Store who logged how many hours last week." });
    await symlink(modules, join(directory, "node_modules"), "dir");
    await writeFile(
      join(directory, "addon.spec.json"),
      JSON.stringify({
        ...spec,
        webhooks: {
          entries: {
            events: ["TIME_ENTRY_DELETED", "TIME_ENTRY_RESTORED"],
            uses: ["timeEntries.get"],
          },
        },
      }),
    );
    await writeFile(join(directory, "workflow/invariants.ts"), lazyInvariants);
    await proposeAddon({ directory });
    await approveAddon({ directory, by: "the test", unattended: true });
    await generateApprovedAddon({ directory });
    const stored = handler.replace(
      /return json\(\{[^]*?\n {2}\}\);/,
      `await ctx.storage.put("reports", "last-week", {
    longest,
    hours: people.map(({ id }) => (lengths.get(id) ?? 0) / 3600),
  });
  return json({ users: [], through: new Date(Date.parse(week.end) - 7 * DAY - 1).toISOString() });`,
    );
    expect(stored).toContain("ctx.storage.put");
    await writeFile(join(directory, "src/handlers/components.hours.views.lastWeek.ts"), stored);
    await writeFile(join(directory, "src/handlers/jobs.hourly.ts"), idleJob);
    await writeFile(
      join(directory, "src/handlers/webhooks.entries.ts"),
      `import type { WebhookHandler } from "../generated/handlers.js";
const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  if (ctx.event === "TIME_ENTRY_DELETED") await ctx.storage.put("deleted", ctx.payload.id, true);
  else await ctx.storage.delete("deleted", ctx.payload.id);
};
export default handler;
`,
    );
    const { ready, checks } = await auditAddon({ directory });
    const message = checks.find(({ id }) => id === "planted")?.message ?? "";
    expect(ready).toBe(false);
    expect(message).toMatch(/3600` is always 0\. With it, INSERT INTO clockify_addon_data/);
    expect(message).toMatch(
      /- 7 \* DAY` is .*\+ 7 \* DAY`\. With it, GET \/api\/last-week .*through/,
    );
    expect(message).toMatch(/never learns that an entry was deleted\. With it, INSERT INTO/);
  });
});

describe("bugs that a project lists itself", () => {
  async function example(list: unknown) {
    const directory = await mkdtemp(join(tmpdir(), "planted-declared-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    await cp(join(repository, "examples/time-ledger"), directory, {
      recursive: true,
      filter: (path) => !/\/(node_modules|dist)(\/|$)/.test(path),
    });
    await symlink(modules, join(directory, "node_modules"), "dir");
    await writeFile(join(directory, "tests/planted.json"), JSON.stringify(list));
    return directory;
  }

  it("refuses an entry whose text is not in the file exactly once", async () => {
    const bug = { bug: "a lost row", file: "src/lib/ledger.ts", from: "no such text", to: "" };
    await expect(checkPlantedBugs({ directory: await example([bug]) })).rejects.toThrow(
      /tests\/planted\.json.*a lost row.*exactly once/s,
    );
  });

  it("refuses an entry that proves nothing, because it does not compile, changes nothing or does not load", async () => {
    const source = "export const limit = (() => 3)();\n";
    for (const [to, message] of [
      ["(() => 3)(", /bug .*does not compile/s],
      ['"3" * 2', /bug .*does not compile/s],
      ["(() => 3)()", /the same text/],
      ["((): number => JSON.parse(String()))()", /tests\/a\.test\.ts does not load/],
    ] as const) {
      const directory = await project({
        "src/a.ts": source,
        "tests/a.test.ts": testFile(
          'import { limit } from "../src/a.js";\ntest("limit", () => assert.equal(limit, 3));',
        ),
        "tests/planted.json": declaredList(["(() => 3)()", to]),
      });
      await expect(checkPlantedBugs({ directory }), to).rejects.toThrow(message);
    }
  });
});

describe("where the planted bugs can never be", () => {
  const marks = /planted|loses the end of the list|always 0/i;

  it("no published entry point of the kit holds a switch for them", async () => {
    const folder = join(repository, "addon-sdk/dist/esm");
    const files = (await readdir(folder, { recursive: true })).filter((name) =>
      name.endsWith(".js"),
    );
    expect(files.length).toBeGreaterThan(50);
    for (const name of files)
      expect(await readFile(join(folder, name), "utf8"), name).not.toMatch(marks);
  });

  it("the bundle that a project deploys does not hold them", async () => {
    const out = await mkdtemp(join(tmpdir(), "planted-bundle-"));
    onTestFinished(() => rm(out, { recursive: true, force: true }));
    const name = await bundleAddon(join(repository, "examples/time-ledger"), out, {
      runtime: "node",
      store: "sqlite",
    });
    const bundle = await readFile(join(out, name), "utf8");
    expect(bundle).toContain("ledger_entries");
    expect(bundle).not.toMatch(marks);
  });
});
