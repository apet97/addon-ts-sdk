import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import * as kit from "@apet97/clockify-addon-sdk/define";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { approvalPeriod, coveredApprovalPeriod } from "@apet97/clockify115-sdk/dates";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { checkPlantedBugs, plantedLines, type PlantedReport } from "create-clockify-addon";
import {
  chooseSites,
  codeSites,
  plantSite,
  probeSites,
} from "../../create-clockify-addon/src/planted/sites.mjs";
import { helperBugs, helpersWithoutBug } from "../../create-clockify-addon/src/planted/helpers.mjs";
import { plantedCheck, plantedVerdict } from "../../create-clockify-addon/src/planted/report.mjs";
import {
  bySpeed,
  commonIds,
  effectOf,
  hiddenDifference,
  testScript,
  visibleDifference,
  withoutRandomIds,
} from "../../create-clockify-addon/src/planted/run.mjs";
import { createdRecords, steady } from "../../create-clockify-addon/src/planted/steady.mjs";
import { bundleAddon } from "../../create-clockify-addon/src/workflow.mjs";
import { noWorker } from "./node-needs";

const repository = resolve(import.meta.dirname, "../..");
const creator = join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs");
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
      export const total = (seconds: number, more: number, rest: number) => seconds + more + rest;
    `;
    const sites = codeSites(ts, "src/a.ts", text);
    const runtime =
      "data:text/javascript," +
      encodeURIComponent(`export const seen = {};
        const run = { "<": (a, b) => a < b, ">=": (a, b) => a >= b, "-": (a, b) => a - b, "+": (a, b) => a + b };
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
      total(seconds: number, more: number, rest: number): number;
    };
    expect([probed.inside(5, 5, 7), probed.inside(7, 5, 7), probed.inside(4, 5, 7)]).toEqual([
      true,
      false,
      false,
    ]);
    expect(probed.hours(0, 7_200_000)).toBe(2);
    expect(probed.total(60, 30, 0)).toBe(90);
    const { seen } = (await import(/* @vite-ignore */ runtime)) as {
      seen: Record<string, unknown[]>;
    };
    // Both sums of the last line begin at the same column, and each is a place of its own.
    expect(Object.values(seen).toSorted()).toEqual(
      [[4, ">=", 5], [7, "<", 7], [7_200_000, "-", 0], [2], [60, "+", 30], [90, "+", 0]].toSorted(),
    );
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

  it("names a wrong value that is another one in each run, and nothing that one run with the bug lacks", () => {
    const [right, wrong, again] = ["1", "2", "3"].map((value) => saw({ page: [value] }));
    expect(effectOf([right!, right!], [wrong!, wrong!])).toEqual({
      difference: { what: "page", was: "1", is: "2" },
    });
    expect(effectOf([right!, right!], [wrong!, again!])).toEqual({
      undecided: { what: "page", was: "1", is: "2" },
    });
    const more = (value: string) => saw({ page: ["1"], "PUT /entries": [value] });
    expect(effectOf([right!, right!], [more("2"), more("3")])).toEqual({
      undecided: { what: "PUT /entries", was: undefined, is: "2" },
    });
    expect(effectOf([right!, right!], [wrong!, again!, right!])).toBe(undefined);
    expect(effectOf([right!, right!], [more("2"), more("2"), right!])).toBe(undefined);
  });

  it("needs no more runs once the runs so far show no effect", () => {
    // A run shows one of these answers. So this tries each combination of three runs without the bug and two with it.
    const runs = [undefined, ["1"], ["2"], ["1", "2"], ["3"]].map((page) =>
      saw(page ? { page } : {}),
    );
    const settled = [];
    for (const right of runs)
      for (const second of runs)
        for (const wrong of runs)
          if (!effectOf([right, second], [wrong])) settled.push([right, second, wrong] as const);
    for (const [right, second, wrong] of settled)
      for (const third of runs)
        for (const again of runs)
          expect(effectOf([right, second, third], [wrong, again])).toBe(undefined);
    // A page that differs without the bug too is enough for that.
    const [, one, two, both] = runs;
    expect(settled).toContainEqual([both, one, two]);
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
    // The signature of a webhook ends 100 years later.
    const ends = (ms: number) => signed(ms + 100 * 365 * 86_400_000);
    expect(ends(now)).toBe(ends(now - 130_000));
    expect(ends(now - 900_000)).not.toBe(ends(now + 900_000));
  });

  it("names a new record by what the add-on sent, because two records sent at once can swap their IDs", () => {
    const [first, second] = ["1", "2"].map((end) => "e9".padEnd(23, "0") + end) as [string, string];
    const stored = (ids: Readonly<Record<string, string>>, row: string) => {
      const records = createdRecords();
      for (const [text, id] of Object.entries(ids))
        records.add(id, `POST /time-entries {"description":"${text}"}`);
      return records.name(`["row 1","${ids[row]}","5e4117fe8c625f38930d57b7"]`);
    };
    const right = stored({ a: first, b: second }, "a");
    expect(stored({ a: second, b: first }, "a")).toBe(right);
    expect(right).toContain("5e4117fe8c625f38930d57b7");
    // A row with the ID of the other record is still wrong.
    expect(stored({ a: first, b: second }, "b")).not.toBe(right);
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
          seriesOf: () => null,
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

  it.each([
    ["WEEKLY", "2026-12-07", "2026-11-30"],
    ["SEMI_MONTHLY", "2026-12-01", "2026-11-16"],
    ["MONTHLY", "2026-12-01", "2026-11-01"],
  ] as const)(
    "asks for the %s approval period before the right one",
    async (kind, right, wrong) => {
      const person = { timeZone: NEW_YORK, weekStart: "MONDAY" } as const;
      for (const [name, real] of Object.entries({ approvalPeriod, coveredApprovalPeriod })) {
        expect(real("2026-12-08", person, kind).periodStart, name).toBe(`${right}T00:00:00Z`);
        const { helper } = await runtimeWith({ helper: name, bug: "week" });
        const planted = helper(name, real as never) as unknown as typeof real;
        const { periodStart, from } = planted("2026-12-08", person, kind);
        expect([periodStart, from], name).toEqual([`${wrong}T00:00:00Z`, wrong]);
      }
    },
  );

  it("takes the user of a request's token for another one, also without the Buffer that a Worker lacks", async () => {
    const { helper, watchedAddon } = await runtimeWith({ helper: "timeEntriesIn", bug: "user" });
    const addon = {
      definition: {},
      instantiate: async () => ({ handle: async () => ({ status: 200 }) }),
    };
    const define = watchedAddon((() => addon) as never, kit.redefineAddon);
    const app = await define({} as never).instantiate({} as never);
    // Not every name in a token is ASCII.
    const claims = Buffer.from(JSON.stringify({ name: "Zoë", user: "bo" })).toString("base64url");
    vi.stubGlobal("Buffer", undefined);
    onTestFinished(() => void vi.unstubAllGlobals());
    await app.handle({ headers: { "x-addon-token": `head.${claims}.signature` } } as never);
    const real = async function* (_client: unknown, _window: unknown, options: unknown) {
      yield* (options as { userIds: string[] }).userIds.map((userId) => ({ id: userId }));
    };
    const read = helper("timeEntriesIn", real) as typeof real;
    const window = { start: "2026-12-21T00:00:00.000Z", end: "2026-12-28T00:00:00.000Z" };
    const found: unknown[] = [];
    for await (const entry of read({}, window, { userIds: ["ana"] })) found.push(entry);
    expect(found).toEqual([{ id: "bo" }]);
  });

  it("changes a sum over all people only when one of them has no entries", async () => {
    const { helper } = await runtimeWith({ helper: "timeEntriesIn", bug: "user" });
    const window = { start: "2026-12-21T00:00:00.000Z", end: "2026-12-28T00:00:00.000Z" };
    const sum = async (hours: Readonly<Record<string, number>>) => {
      const real = async function* (_client: unknown, _window: unknown, options: unknown) {
        for (const userId of (options as { userIds: string[] }).userIds)
          if (hours[userId]) yield { userId, hours: hours[userId] };
      };
      const read = helper("timeEntriesIn", real) as typeof real;
      let all = 0;
      for await (const entry of read({}, window, { userIds: ["ana", "bo"] })) all += entry.hours;
      return all;
    };
    // The two only change places, so the report says to save entries for one of them.
    expect(await sum({ ana: 1, bo: 2 })).toBe(3);
    expect(await sum({ ana: 1 })).toBe(2);
    expect(await sum({ bo: 2 })).toBe(4);
  });

  it("reads the entries of each person once, so the bug does not use up a test's request budget", async () => {
    const { helper } = await runtimeWith({ helper: "timeEntriesIn", bug: "user" });
    const window = { start: "2026-12-21T00:00:00.000Z", end: "2026-12-28T00:00:00.000Z" };
    const reads: string[] = [];
    const real = async function* (_client: unknown, _window: unknown, options: unknown) {
      for (const userId of (options as { userIds: string[] }).userIds) {
        reads.push(userId);
        if (userId === "eve") yield { userId, hours: 5 };
      }
    };
    const read = helper("timeEntriesIn", real) as typeof real;
    const userIds = ["ana", "bo", "cy", "dee", "eve"];
    const found: unknown[] = [];
    for await (const entry of read({}, window, { userIds })) found.push(entry);
    expect(found).toEqual(userIds.map((userId) => ({ userId, hours: 5 })));
    expect(reads.toSorted()).toEqual(userIds);
  });

  it("takes the entry at the end of a period from a list that reads its bounds in whole seconds", async () => {
    const { helper } = await runtimeWith({ helper: "timeEntriesIn", bug: "end" });
    const entry = { timeInterval: { start: "2026-12-28T00:00:00Z", end: "2026-12-28T01:00:00Z" } };
    const real = async function* (_client: unknown, window: unknown, _options: unknown) {
      const end = Math.floor(Date.parse((window as { end: string }).end) / 1000);
      if (Date.parse(entry.timeInterval.start) / 1000 < end) yield entry;
    };
    const window = { start: "2026-12-21T00:00:00.000Z", end: "2026-12-28T00:00:00.000Z" };
    const found = async (read: typeof real) => {
      const entries: unknown[] = [];
      for await (const each of read({}, window, { userIds: ["ana"] })) entries.push(each);
      return entries;
    };
    expect(await found(real)).toEqual([]);
    expect(await found(helper("timeEntriesIn", real) as typeof real)).toEqual([entry]);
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

  it("notes which record a write names and what an outside service gets, and leaves the count of the queries", async () => {
    const [workspace, first, second] = [..."abc"].map((digit) => digit.repeat(24));
    const folder = await runtimeFolder({ helper: "none", bug: "none" });
    const record = join(folder, "record.jsonl");
    await writeFile(
      join(folder, "run.mjs"),
      `import { watchedAddon } from "./runtime.mjs";
      globalThis.fetch = async () => new Response("{}");
      const addon = {
        definition: { outside: { chat: {} } },
        async instantiate(env) {
          const send = globalThis.fetch;
          return {
            async handle() {
              const headers = { "x-addon-outside-service": "chat" };
              if (env.now) {
                const body = new Date(env.now()).toISOString();
                await send("http://127.0.0.1/hooks/time", { method: "POST", headers, body });
                return { status: 200, body: "" };
              }
              await send("http://127.0.0.1/hooks/team", { method: "POST", headers, body: "Ana: 3 h" });
              await send("http://127.0.0.1/other", { method: "POST", body: "no service" });
              const entries = "https://api.example/v1/workspaces/${workspace}/time-entries/";
              await env.fetch(entries + "${first}", { method: "PUT", body: "one" });
              await env.fetch(entries + "${second}", { method: "PUT", body: "two" });
              return { status: 200, body: "queries " + env.db.queries() };
            },
          };
        },
      };
      const app = await watchedAddon(() => addon)({}).instantiate({
        fetch: globalThis.fetch,
        db: { dialect: "sqlite", queries: () => 7 },
      });
      await app.handle({ method: "GET", path: "/panel", headers: {} });
      // Another test of the same file starts the add-on at a time of its own.
      const now = () => Date.parse("2026-03-04T05:06:07Z");
      const other = await watchedAddon(() => addon)({}).instantiate({ fetch: globalThis.fetch, now });
      await other.handle({ method: "GET", path: "/other", headers: {} });`,
    );
    const { status, stderr } = spawnSync(process.execPath, [join(folder, "run.mjs")], {
      encoding: "utf8",
      env: { ...process.env, CLOCKIFY_PLANTED_RECORD: record },
    });
    expect(status, stderr).toBe(0);
    const { seen } = JSON.parse(await readFile(record, "utf8")) as { seen: [string, string[]][] };
    expect(Object.fromEntries(seen)).toEqual({
      "POST /hooks/team of outside.chat": ["Ana: 3 h"],
      [`PUT /v1/workspaces/${workspace}/time-entries/${first}`]: ["one"],
      [`PUT /v1/workspaces/${workspace}/time-entries/${second}`]: ["two"],
      "GET /panel answered 200": ["queries 7"],
      "POST /hooks/time of outside.chat": ["~now"],
      "GET /other answered 200": [""],
    });
  });

  it("ends a request at the add-on's deadline, so that a test clock does not wait for its answer in real time", async () => {
    const folder = await runtimeFolder({ helper: "none", bug: "none" });
    await writeFile(
      join(folder, "run.mjs"),
      `import { createServer } from "node:http";
      import { setTimeout as delay } from "node:timers/promises";
      import { watchedAddon } from "./runtime.mjs";
      const server = createServer(() => {}).listen(0, "127.0.0.1");
      await new Promise((done) => server.once("listening", done));
      const url = "http://127.0.0.1:" + server.address().port;
      const addon = {
        definition: { outside: { chat: {} } },
        instantiate: async (env) => ({ handle: async () => ({}), fetch: env.fetch }),
      };
      const { fetch } = await watchedAddon(() => addon)({}).instantiate({ fetch: globalThis.fetch });
      const headers = { "x-addon-outside-service": "chat" };
      const ended = [];
      for (const [name, send] of [["service", globalThis.fetch], ["Clockify", fetch]]) {
        const deadline = new AbortController();
        const init = { method: "POST", headers, body: "{}", signal: deadline.signal };
        send(url, init).catch(() => ended.push(name));
        await delay(100);
        // The request that the watcher made itself is garbage by now.
        for (let round = 0; round < 3; round++) await delay(10, gc());
        deadline.abort();
        await delay(100);
      }
      console.log(ended.join());
      process.exit();`,
    );
    const { stdout, stderr } = spawnSync(
      process.execPath,
      ["--expose-gc", join(folder, "run.mjs")],
      {
        encoding: "utf8",
        env: { ...process.env, CLOCKIFY_PLANTED_RECORD: join(folder, "record.jsonl") },
      },
    );
    expect(stdout.trim(), stderr).toBe("service,Clockify");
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
  const folder = await runtimeFolder(bug);
  return (await import(/* @vite-ignore */ join(folder, "runtime.mjs"))) as Planted;
}

async function runtimeFolder(bug: { readonly helper: string; readonly bug: string }) {
  const folder = await mkdtemp(join(tmpdir(), "planted-runtime-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  for (const name of ["runtime.mjs", "steady.mjs", "clone.mjs"])
    await cp(join(repository, "create-clockify-addon/src/planted", name), join(folder, name));
  await writeFile(join(folder, "bug.mjs"), `export default ${JSON.stringify(bug)};`);
  return folder;
}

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
      /^warning E_PLANTED_TEST Run npm test: tests\/source\.test\.ts fails in an unchanged copy .* If npm test passes, the test reads or changes the text of src, or it needs a file.* It failed in "reads src"/m,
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

  it("does not miss an entry at the edge of a period that no entry can start at", async () => {
    const reader = (start: string, end: string) => `import { timeEntriesIn } from "${define}";
type Client = Parameters<typeof timeEntriesIn>[0];
export async function count(clockify: Client) {
  let entries = 0;
  for await (const _ of timeEntriesIn(clockify, { start: "${start}", end: "${end}" }, { userId: "ana" })) entries++;
  return entries;
}`;
    const directory = await project({
      "src/whole.ts": reader("2026-12-01T00:00:00Z", "2026-12-02T00:00:00.000Z"),
      // Clockify keeps the start of an entry in whole seconds.
      "src/between.ts": reader("2026-12-01T00:00:00.500Z", "2026-12-02T00:00:00.001Z"),
      "tests/count.test.ts": testFile(`import * as between from "../src/between.js";
import * as whole from "../src/whole.js";
const listForUser = async () => [{ id: "1", userId: "ana", type: "REGULAR", timeInterval: { start: "2026-12-01T08:00:00Z", end: "2026-12-01T09:00:00Z" } }];
test("one entry", async () => {
  for (const { count } of [between, whole])
    assert.equal(await count({ timeEntries: { listForUser } } as never), 1);
});`),
    });
    const { missed } = await checkPlantedBugs({ directory });
    const atEdge = missed.filter(({ bug }) => /starts exactly when/.test(bug));
    expect(atEdge.map(({ places }) => places[0]!.split(":")[0])).toEqual([
      "src/whole.ts",
      "src/whole.ts",
    ]);
  });

  it("reads the flags and the nested test files from the test script", () => {
    const read = (script?: string) => {
      const { flags, runs } = testScript(script);
      return [flags.join(" "), runs("tests/unit/deep/a.test.ts")];
    };
    const usual = "--import tsx";
    for (const [script, ...said] of [
      [undefined, usual, false],
      ["vitest run", usual, false],
      ["node --import tsx --test tests/*.test.ts", usual, false],
      ["node --import tsx --test ./tests/a.test.ts && node scripts/after.js", usual, false],
      ["tsc --noEmit && node --import tsx --test tests/*.test.ts; echo done", usual, false],
      [
        "node --import tsx --test-reporter spec --test-timeout=9 --test tests/*.test.ts",
        usual,
        false,
      ],
      [
        "node --env-file=.env --test-name-pattern 'a b' --test tests/*.test.ts",
        "--env-file=.env",
        false,
      ],
      [
        "node -r ./tests/env.cjs --import ./tests/setup.ts --test",
        "-r ./tests/env.cjs --import ./tests/setup.ts",
        true,
      ],
      ["node --import tsx --test tests/*.test.ts 2>&1 | tee out.log", usual, false],
      ["node --import tsx --test 'tests/**/*.test.ts'", usual, true],
      ['node --import tsx --test tests/*.test.ts "./tests/unit/**/*.test.ts"', usual, true],
      ["tsx --test tests/unit/deep/*.test.ts", usual, true],
      ["node --import tsx --test", usual, true],
    ] as const)
      expect(read(script), script).toEqual(said);
  });

  it("finds a helper in single quotes and runs the tests in a folder that the script names", async () => {
    const directory = await project({
      "package.json": JSON.stringify({
        type: "module",
        scripts: { test: "node --import tsx --test 'tests/**/*.test.ts' && node after.js" },
      }),
      "src/week.ts": `import { localPeriod } from '@apet97/clockify115-sdk/dates';
export const start = (day: string) =>
  localPeriod(day, { timeZone: "Asia/Tokyo", period: "week", weekStart: "MONDAY" }).start;
`,
      "tests/a.test.ts": testFile('test("nothing", () => assert.ok(true));'),
      "tests/unit/week.test.ts": testFile(`import { start } from "../../src/week.js";
test("week", () => assert.equal(start("2026-12-22"), "2026-12-20T15:00:00.000Z"));`),
    });
    const report = await checkPlantedBugs({ directory });
    expect(report).toMatchObject({ ok: true, missed: [], unseen: [], skipped: [] });
    expect(report.noticed).toBe(3);
  });

  it("does not say that the add-on does not load when its only test fails now and then", async () => {
    const once = join(await mkdtemp(join(tmpdir(), "planted-once-")), "failed");
    onTestFinished(() => rm(dirname(once), { recursive: true, force: true }));
    const directory = await project({
      "src/a.ts": "export const late = (at: number, end: number) => at >= end;\n",
      "tests/a.test.ts": testFile(`import { existsSync, writeFileSync } from "node:fs";
import { late } from "../src/a.js";
test("late", () => {
  if (late(8, 8) || existsSync(${JSON.stringify(once)})) return;
  writeFileSync(${JSON.stringify(once)}, "");
  assert.fail("busy");
});`),
    });
    const { ok, missed, unseen } = await checkPlantedBugs({ directory });
    expect({ ok, unseen }).toEqual({ ok: false, unseen: [] });
    expect(missed).toMatchObject([
      { why: "Only a test that fails now and then runs this code: tests/a.test.ts." },
    ]);
  });

  it("counts a second user of the test whom the add-on itself never asks for", async () => {
    const directory = await project({
      "src/a.ts": `import { timeEntriesIn } from "@apet97/clockify-addon-sdk/define";
type Client = Parameters<typeof timeEntriesIn>[0];
const window = { start: "2026-12-21T00:00:00.000Z", end: "2026-12-28T00:00:00.000Z" };
export async function own(client: Client) {
  const found: (string | undefined)[] = [];
  for await (const entry of timeEntriesIn(client, window, { types: "all", userId: "u1" })) found.push(entry.id);
  return found;
}
`,
      "tests/a.test.ts": testFile(`import { own } from "../src/a.js";
const timeInterval = { start: "2026-12-22T10:00:00Z", end: "2026-12-22T11:00:00Z" };
const listForUser = ({ userId }: { userId: string }) => Promise.resolve([{ id: "of " + userId, timeInterval }]);
const list = () => Promise.resolve([{ id: "u1" }, { id: "u2" }]);
test("only their own", async () =>
  assert.deepEqual(await own({ timeEntries: { listForUser }, users: { list } } as never), ["of u1"]));`),
    });
    const { missed } = await checkPlantedBugs({ directory });
    expect(missed.map(({ bug }) => bug)).not.toContain(
      "timeEntriesIn reads another user's entries.",
    );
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
      "timeEntriesIn reads another user's entries. No test has a second user, whom the add-on can list, with entries in the period.",
    );
    const unread = await project({
      "src/a.ts": `import { timeEntriesIn } from "@apet97/clockify-addon-sdk/define";
type Client = Parameters<typeof timeEntriesIn>[0];
const window = { start: "2026-12-21T00:00:00.000Z", end: "2026-12-28T00:00:00.000Z" };
export const entries = (client: Client) => timeEntriesIn(client, window, { types: "all", userIds: ["u1"] });
`,
      "tests/a.test.ts": testFile(`import { entries } from "../src/a.js";
test("no loop over the entries", () => assert.ok(entries({} as never)));`),
    });
    const { missed } = await checkPlantedBugs({ directory: unread });
    expect(missed.map(({ bug, why }) => `${bug} ${why ?? ""}`)).toContain(
      "timeEntriesIn reads the period one week early. No test has a read of the period.",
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

  it("notices a bug that only a test in a Worker checks, and says that it records nothing there", async ({
    skip,
  }) => {
    if (noWorker) return skip(noWorker);
    const directory = await project({
      "addon.spec.json": JSON.stringify({ runtime: "worker" }),
      "src/a.ts": `import { dayIn, startOfDayIn } from "@apet97/clockify115-sdk/dates";
export const long = (seconds: number) => seconds > 28_800;
export const free = (day: number) => day > 5;
export const today = () => dayIn("2026-12-22T03:00:00Z", "America/New_York");
export const midnight = () => startOfDayIn("2026-12-22", "America/New_York");
`,
      "tests/node.test.ts": testFile(`import { long } from "../src/a.js";
test("runs the limit in Node and checks nothing", () => assert.equal(typeof long(28_800), "boolean"));`),
      "tests/worker.test.ts": testFile(`import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
test("the Worker knows the limit and the day", async (t) => {
  const { outputFiles } = await build({
    bundle: true,
    format: "esm",
    write: false,
    target: "es2022",
    external: ["cloudflare:workers"],
    stdin: {
      resolveDir: process.cwd(),
      contents: \`import { free, long, midnight, today } from "./src/a.ts";
export default { fetch: () => Response.json([long(28_800), today(), typeof free(5), typeof midnight()]) };\`,
    },
  });
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: outputFiles[0]!.text,
      compatibilityDate: "2026-07-12",
    }),
  );
  t.after(() => worker.dispose());
  const response = await worker.dispatchFetch("http://localhost/");
  assert.deepEqual((await response.json() as unknown[]).slice(0, 2), [false, "2026-12-21"]);
});`),
    });
    const report = await checkPlantedBugs({ directory });
    expect(report.skipped).toEqual([]);
    // The limit, the day in the wrong time zone and the day before. Nothing checks the midnight.
    expect(report.noticed).toBe(3);
    expect(report.missed.map(({ bug, why }) => `${bug} ${why}`).toSorted()).toEqual(
      ["in UTC instead of the right time zone", "one day early", "one week early"].map(
        (wrong) => `startOfDayIn reads the period ${wrong}. No test in Node runs this code.`,
      ),
    );
    expect(plantedLines(report)).toEqual(
      expect.arrayContaining([
        "note No test in Node runs these comparisons and lengths: src/a.ts:3 `day > 5`.",
        "note This check records only what runs in Node. A test that runs the add-on in a Worker counts when it fails.",
      ]),
    );
  });

  it("fails when no bug at all was noticed", async () => {
    const report = await checkPlantedBugs({ directory: await project(quiet) });
    expect([report.tried, report.noticed, report.missed, report.ok]).toEqual([1, 0, [], false]);
    const lines = plantedLines(report);
    expect(lines[0]).toMatch(/^warning E_PLANTED_NONE No test .* any of the 1 planted bugs/);
    expect(plantedVerdict(lines.join("\n"))?.ok).toBe(false);
  });

  it("tries each bug in exactly one of two parts, also when their number is odd", async () => {
    // Two bugs in dayIn, two limits and three entries of its own list. The test runs everything and checks nothing.
    const directory = await project({
      "src/a.ts": `import { dayIn } from "@apet97/clockify115-sdk/dates";
export const today = () => dayIn("2026-12-22T03:00:00Z", "America/New_York");
export const long = (seconds: number) => seconds > 28_800;
export const short = (seconds: number) => seconds < 60;
export const one = 1;
export const two = 2;
export const three = 3;
`,
      "tests/a.test.ts": testFile(`import * as a from "../src/a.js";
test("runs everything", () => void [a.today(), a.long(28_800), a.short(60)]);`),
      "tests/planted.json": declaredList(
        ["one = 1", "one = 9"],
        ["two = 2", "two = 9"],
        ["three = 3", "three = 9"],
      ),
    });
    const bugs = async (part?: { number: number; of: number }) => {
      const report = await checkPlantedBugs({ directory, part });
      const all = [...report.missed, ...report.unseen].map(({ places, bug }) => `${places} ${bug}`);
      expect([report.planned, report.tried]).toEqual([all.length, all.length]);
      return all.toSorted();
    };
    const all = await bugs();
    const one = await bugs({ number: 1, of: 2 });
    const two = await bugs({ number: 2, of: 2 });
    expect([all.length, one.length, two.length]).toEqual([7, 4, 3]);
    expect([...one, ...two].toSorted()).toEqual(all);
  });

  it("runs a slow file twice at once in one of the parts, and in another one only when a bug or a place needs it", async () => {
    const runs = join(await mkdtemp(join(tmpdir(), "planted-runs-")), "runs");
    onTestFinished(() => rm(dirname(runs), { recursive: true, force: true }));
    // The name of checkInvariants makes a file slow by nature.
    const slow = (body: string) =>
      testFile(`import { appendFileSync } from "node:fs";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import * as a from "../src/a.js";
test("as slow as checkInvariants", async () => {
  appendFileSync(${JSON.stringify(runs)}, "run\\n");
  ${body}
});`);
    const files = {
      "src/a.ts": `export const long = (seconds: number) => seconds > 28_800;
export const short = (seconds: number) => seconds < 60;
`,
      "tests/quick.test.ts": testFile(`import { long, short } from "../src/a.js";
test("both limits", () => assert.deepEqual([long(28_800), short(60)], [false, false]));`),
      // Another process on this port makes it fail.
      "tests/slow.test.ts": slow(`const server = createServer();
  await new Promise<void>((done, failed) => server.once("error", failed).listen(48732, "127.0.0.1", done));
  await delay(1_500);
  server.close();`),
    };
    const parts = async (directory: string) => [
      await checkPlantedBugs({ directory, part: { number: 1, of: 2 } }),
      await checkPlantedBugs({ directory, part: { number: 2, of: 2 } }),
    ];
    const reports = await parts(await project(files));
    expect(reports.map(({ noticed }) => noticed)).toEqual([1, 1]);
    // One part finds that the file needs the port for itself: two runs at once, and one alone. The other part needs no run.
    expect(reports.flatMap(({ skipped }) => skipped)).toMatchObject([
      { test: "tests/slow.test.ts", unstable: true },
    ]);
    expect((await readFile(runs, "utf8")).split("\n").length - 1).toBe(3);

    const needed = await parts(
      await project({
        ...files,
        "tests/quick.test.ts": testFile(`import { long } from "../src/a.js";
test("calls one and checks nothing", () => void long(1));`),
        "tests/slow.test.ts": slow(
          "assert.deepEqual([a.long(28_800), a.short(60)], [false, false]);",
        ),
      }),
    );
    for (const report of needed)
      expect(report).toMatchObject({
        ...{ planned: 1, tried: 1, noticed: 1 },
        ...{ unreached: [], untested: [], skipped: [], slow: [] },
      });
  });

  it("says that a part has no bug, and takes no part for an answer about all bugs", async () => {
    const directory = await project(quiet);
    const creator = join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs");
    const run = (part: string) => {
      const words = [creator, directory, "--planted", "--part", part];
      const { status, stdout, stderr } = spawnSync(process.execPath, words, { encoding: "utf8" });
      return { status, stdout, stderr };
    };
    expect(run("2/2")).toEqual({
      status: 0,
      stdout: "Planted bugs, part 2 of 2: this part has no bug.\n",
      stderr: "",
    });
    // The only bug has no effect. Another part may have one that a test notices, so this is no failure here.
    const { status, stdout } = run("1/2");
    expect([status, stdout]).toEqual([
      0,
      expect.stringMatching(
        /^note src\/a\.ts:3: .*\nPlanted bugs, part 1 of 2: 1 tried, 0 noticed, 0 missed, 1 without a visible effect \(\d+ s\)\.\n$/,
      ),
    ]);
    expect(plantedVerdict(stdout)).toBe(undefined);
    for (const wrong of ["0/2", "3/2", "1"])
      expect(run(wrong), wrong).toMatchObject({
        status: 1,
        stderr: expect.stringContaining("such as 1/2"),
      });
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

  it.skipIf(process.platform === "win32")(
    "goes on when a test process has ended just before it is killed",
    async () => {
      const directory = await project({
        "src/a.ts": "export const long = (seconds: number) => seconds > 28_800;\n",
        "tests/a.test.ts": testFile(`import { long } from "../src/a.js";
test("the limit itself is not long", () => assert.equal(long(28_800), false));`),
      });
      // What macOS answers then.
      const kill = vi.spyOn(process, "kill").mockImplementation(() => {
        throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
      });
      onTestFinished(() => kill.mockRestore());
      expect(await checkPlantedBugs({ directory })).toMatchObject({ tried: 1, noticed: 1 });
      expect(kill).toHaveBeenCalled();
    },
  );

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

  it("goes on without a test file that is too slow for the time limit, and calls nothing missed that it could notice", async () => {
    const directory = await project({
      "src/a.ts": `export const over = (now: number, end: number) => now > end;
export const early = (now: number, start: number) => now < start;
export const due = (now: number, end: number) => now >= end;
`,
      // It notices the first bug, and it meets the third one without a word.
      "tests/quick.test.ts": testFile(`import { due, over } from "../src/a.js";
test("quick", () => assert.equal(over(due(5, 5) ? 5 : 4, 5), false));`),
      "tests/slow.test.ts": testFile(`import { early } from "../src/a.js";
test("slow", async () => {
  await new Promise((done) => setTimeout(done, 60_000));
  assert.equal(early(5, 5), false);
});`),
    });
    const report = await checkPlantedBugs({ directory, within: 10 });
    expect(report).toMatchObject({
      ok: true,
      planned: 3,
      tried: 1,
      noticed: 1,
      missed: [],
      undecided: [],
      unseen: [],
      untested: [],
      unreached: [],
      skipped: [],
      slow: ["tests/slow.test.ts"],
      onlySlow: ["src/a.ts:2", "src/a.ts:3"],
    });
    const lines = plantedLines(report);
    expect(lines.join("\n")).not.toContain("warning");
    expect(lines).toContain(
      "note Not tried, because only a file that is too slow could notice a bug there: src/a.ts:2, src/a.ts:3.",
    );
    expect(lines.at(-1)).toMatch(/^Planted bugs: 1 of 3 tried, 1 noticed, 0 missed/);
  });

  it("takes the test files for slow that play many records or start a Worker", async () => {
    const directory = await project({
      "tests/builds.test.ts": 'import { build } from "esbuild";\n',
      "tests/days.test.ts": 'import { day } from "./data.js";\n',
      "tests/invariants.test.ts":
        'import { checkInvariants } from "@apet97/clockify-addon-sdk/testing";\n',
      "tests/stores.test.ts": 'import { startTwin } from "./twin.js";\n',
      "tests/totals.test.ts": "",
      "tests/data.ts": "export const day = 1;\n",
      "tests/twin.ts": 'import { Miniflare } from "miniflare";\n',
    });
    const [builds, days, invariants, stores, totals] = [
      "builds",
      "days",
      "invariants",
      "stores",
      "totals",
    ].map((name) => `tests/${name}.test.ts`);
    expect(await bySpeed({ directory, tests: [builds, days, invariants, stores, totals] })).toEqual(
      [
        [days, totals],
        [builds, invariants, stores],
      ],
    );
  });

  it("ends at the time limit without a failure, and says so when it tried no bug", async () => {
    const directory = await project({
      "src/a.ts": quiet["src/a.ts"],
      "tests/slow.test.ts": testFile(
        'test("slow", () => new Promise((done) => setTimeout(done, 20_000)));',
      ),
    });
    const report = await checkPlantedBugs({ directory, within: 5 });
    expect(report).toMatchObject({ ok: true, planned: 1, tried: 0, missed: [], skipped: [] });
    expect(report.slow).toEqual(["tests/slow.test.ts"]);
    expect(report.ms).toBeLessThan(15_000);
    const lines = plantedLines(report);
    expect(lines.at(-2)).toMatch(/^Planted bugs: 0 of 1 tried, 0 noticed/);
    expect(lines.at(-1)).toMatch(
      /^warning E_PLANTED_TIME 0 of 1 bugs tried in \d+ s: this run proves nothing about the tests\. Run npm run planted\.$/,
    );
    // The workflow does not take such a run as an answer.
    expect(plantedVerdict(lines.join("\n"))).toBe(undefined);
    expect((await readdir(directory)).filter((name) => name.startsWith(".planted"))).toEqual([]);
  });

  it("has no time limit in the workflow's verify, which would try every bug again after it", async () => {
    const directory = await project(quiet);
    const creator = join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs");
    const run = (inWorkflow?: string) => {
      const { status, stdout } = spawnSync(
        process.execPath,
        [creator, directory, "--planted", "--within", "0.001"],
        {
          encoding: "utf8",
          env: { ...process.env, CLOCKIFY_WORKFLOW_RUNS_INVARIANTS: inWorkflow },
        },
      );
      return { status, last: stdout.trim().split("\n").at(-1) };
    };
    expect(run()).toEqual({
      status: 0,
      last: expect.stringMatching(/^warning E_PLANTED_TIME 0 of 1 bugs tried in \d+ s: /),
    });
    expect(run("1").last).toMatch(/^Planted bugs: 1 tried/);
  });

  it("names each test that took no part when a bug was missed, because that test may notice it", async () => {
    const directory = await project({
      "src/a.ts": "export const one = 1;\nexport const two = 2;\n",
      "tests/one.test.ts": testFile(
        'import { one } from "../src/a.js";\ntest("one", () => assert.equal(one, 1));',
      ),
      "tests/two.test.ts": testFile(`import { two } from "../src/a.js";
test("two", () => {
  assert.ok(process.env.A_DATABASE, "Set A_DATABASE");
  assert.equal(two, 2);
});`),
      "tests/planted.json": declaredList(["one = 1", "one = 9"], ["two = 2", "two = 9"]),
    });
    const report = await checkPlantedBugs({ directory });
    const named =
      /^E_PLANTED_TEST Run npm test: tests\/two\.test\.ts fails in an unchanged copy .* a bug that only this test notices counts as missed\. .* It failed in "two": 'Set A_DATABASE'\nE_PLANTED_BUG src\/a\.ts:2: /;
    expect(plantedCheck(report)).toEqual({ ok: false, message: expect.stringMatching(named) });
    expect(plantedVerdict(plantedLines(report).join("\n"))).toEqual(plantedCheck(report));
    // The test could notice the bug, so npm run verify warns and does not fail.
    expect(plantedLines(report)).toContainEqual(expect.stringMatching(/^warning E_PLANTED_BUG /));
    const words = [creator, directory, "--planted"];
    expect(spawnSync(process.execPath, words, { encoding: "utf8" })).toMatchObject({ status: 0 });
    // It is no failure of its own.
    const noticed = { ...report, ok: true, missed: [] };
    // Yet a check that passes says that it did not use the test.
    const passes = {
      ok: true,
      message: expect.stringMatching(
        /^Planted bugs: 2 tried, .*\nE_PLANTED_TEST Run npm test: tests\/two\.test\.ts fails in .* It failed in "two": 'Set A_DATABASE'$/,
      ),
    };
    expect(plantedCheck(noticed)).toEqual(passes);
    expect(plantedVerdict(plantedLines(noticed).join("\n"))).toEqual(passes);
  });

  it("does not try a sum whose last part is always 0, also when the sum inside it is tested", async () => {
    const directory = await project({
      "src/a.ts":
        "export const total = (seconds: number, more: number, rest: number) => seconds + more + rest;\n",
      "tests/a.test.ts": testFile(`import { total } from "../src/a.js";
test("adds", () => assert.equal(total(60, 30, 0), 90));`),
    });
    const report = await checkPlantedBugs({ directory });
    expect([report.tried, report.noticed]).toEqual([1, 1]);
    expect(report.untested).toEqual([{ place: "src/a.ts:1", code: "seconds + more + rest" }]);
  });

  it.each<
    [
      string,
      { shows: string; counts: "missed" | "undecided" | "unseen"; pairs: number; line?: RegExp },
    ]
  >([
    [
      "does not count one more state of a page that slow runs see until a job ends",
      {
        shows: "wrong && turn <= 2 ? ['Checking', 'Done'] : ['Done']",
        counts: "unseen",
        pairs: 2,
      },
    ],
    [
      "does not count an order that a random ID decides",
      {
        shows: "[(wrong ? turn <= 2 : turn > 3) ? 'Bo, Ana' : 'Ana, Bo']",
        counts: "unseen",
        pairs: 2,
      },
    ],
    [
      "counts what all runs with the bug show in the same way",
      {
        shows: "[wrong ? 'Bo, Ana' : 'Ana, Bo']",
        counts: "missed",
        pairs: 3,
        line: /^error E_PLANTED_BUG src\/a\.ts:2: .* With it, GET \/manifest answered 200: .*Bo, Ana.* instead of .*Ana, Bo/,
      },
    ],
    [
      "names a bug with another wrong value in each run",
      {
        shows: "[wrong ? 'Bo ' + turn : 'Ana']",
        counts: "undecided",
        pairs: 3,
        line: /^warning E_PLANTED_UNSTABLE src\/a\.ts:2: .* the answers differ from run to run: GET \/manifest answered 200 gives .*Bo 1.* or .*Ana/,
      },
    ],
  ])("%s", async (_, { shows, counts, pairs, line }) => {
    // Each run writes R (without the bug) or W (with it) when it starts, and a dot when it ends. By its turn it knows
    // what to show, so nothing here depends on chance.
    const log = join(await mkdtemp(join(tmpdir(), "planted-turns-")), "log");
    onTestFinished(() => rm(dirname(log), { recursive: true, force: true }));
    const directory = await project({
      "src/a.ts": `import { defineAddon } from "@apet97/clockify-addon-sdk/define";
export const left = (seconds: number, worked: number) => seconds - worked;
/** An add-on that shows a text in its manifest, which anybody can read. */
export const addon = (description: string) =>
  defineAddon({ key: "texts", name: "Texts", description, baseUrl: "https://texts.example", store: "memory" });
`,
      "tests/a.test.ts": testFile(`import { appendFileSync, readFileSync } from "node:fs";
import { addon, left } from "../src/a.js";
const log = ${JSON.stringify(log)};
test("answers", async () => {
  const wrong = left(60, 60) !== 0;
  const side = wrong ? "W" : "R";
  appendFileSync(log, side);
  const turn = readFileSync(log, "utf8").split(side).length - 1;
  for (const text of ${shows}) {
    const app = await addon(text).instantiate({ parentOrigin: "https://app.clockify.me" });
    const answer = await app.handle({ method: "GET", path: "/manifest", headers: {} });
    await app.shutdown();
    assert.equal(answer.status, 200);
  }
  appendFileSync(log, ".");
});`),
    });
    const report = await checkPlantedBugs({ directory });
    expect(report.skipped).toEqual([]);
    const { missed, undecided, unseen } = report;
    const count = Object.entries({ missed, undecided, unseen }).map(([kind, bugs]) => [
      kind,
      bugs.length,
    ]);
    expect(Object.fromEntries(count)).toEqual({ missed: 0, undecided: 0, unseen: 0, [counts]: 1 });
    if (line) expect(plantedLines(report)[0]).toMatch(line);
    // After two runs side by side and the first one with the bug, the pairs run in turn.
    expect((await readFile(log, "utf8")).slice("RR..".length)).toBe(`W.${"R.W.".repeat(pairs)}`);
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
      slow: [],
      onlySlow: [],
      skipped: [],
      unrecorded: false,
      worker: false,
      ms: 0,
    };
    const lines = plantedLines(report);
    expect(lines[0]).toMatch(
      /^warning E_PLANTED_UNSTABLE src\/a\.ts:1: .* GET \/hours answered 200 gives "0" or "1\.02"\. Give the test fixed data\.$/,
    );
    expect(plantedVerdict(lines.join("\n"))?.ok).toBe(false);
  });
});

describe("bugs that a project lists itself", { timeout: runTimeoutMs }, () => {
  it("names every entry that does not fit the code, with the way out of each", async () => {
    const entry = (bug: string, from: string, more = {}) => ({
      bug,
      file: "src/a.ts",
      from,
      to: "() => 4",
      ...more,
    });
    const directory = await project({
      "src/a.ts": "export const limits = [() => 3, () => 3];\nexport const one = () => 1;\n",
      "tests/planted.json": JSON.stringify([
        entry("no such text", "() => 2"),
        entry("no such text at all", "() => 2", { all: true }),
        entry("twice", "() => 3"),
        entry("fits", "() => 1"),
        entry("no such file", "() => 3", { file: "src/b.ts" }),
        entry("no answer", "() => 3", { all: "yes" }),
      ]),
    });
    const refused = await checkPlantedBugs({ directory }).catch((error: Error) => error.message);
    expect(String(refused).split("\n")).toEqual(
      [
        'E_PLANTED tests/planted.json — Entry 0 (no such text): src/a.ts does not contain the text of "from". Write the',
        'Entry 1 (no such text at all): src/a.ts does not contain the text of "from". Write the',
        'Entry 2 (twice): src/a.ts contains the text of "from" 2 times. If the bug belongs at each of these places, add "all": true',
        "Entry 4 (no such file): there is no src/b.ts. Write the",
        'Entry 5 (no answer): "all" must be true or false.',
      ].map((text) => expect.stringContaining(text)),
    );
  });

  it("plants the bug of an entry with all at each of its places, two or one", async () => {
    const all = (bug: string, from: string, to: string) => ({
      bug,
      file: "src/a.ts",
      from,
      to,
      all: true,
    });
    const directory = await project({
      "src/a.ts": `export const limits = [
  () => 3,
  () => 3,
];
export const names = ["a", "a"];
export const title = "one";
export const labels = {
  first: "b",
  second: "b",
};
`,
      // One test sees only the last of two places, another one only the first. No test sees a label.
      "tests/a.test.ts": testFile(`import { limits, names, title } from "../src/a.js";
test("the last limit", () => assert.equal(limits[1]!(), 3));
test("the first name", () => assert.equal(names[0], "a"));
test("the title", () => assert.equal(title, "one"));`),
      "tests/planted.json": JSON.stringify([
        all("a higher limit", "() => 3", "() => 4"),
        all("another name", '"a"', '"c"'),
        all("another title", '"one"', '"two"'),
        all("other labels", '"b"', '"d"'),
      ]),
    });
    const { tried, noticed, missed } = await checkPlantedBugs({ directory });
    expect({ tried, noticed }).toEqual({ tried: 4, noticed: 3 });
    expect(missed).toMatchObject([
      { kind: "declared", bug: "other labels", places: ["src/a.ts:8", "src/a.ts:9"] },
    ]);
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
