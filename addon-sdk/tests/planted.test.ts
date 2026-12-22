import { cp, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { format } from "prettier";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import {
  approveAddon,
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
import { visibleDifference } from "../../create-clockify-addon/src/planted/run.mjs";
import { bundleAddon } from "../../create-clockify-addon/src/workflow.mjs";

const repository = resolve(import.meta.dirname, "../..");
const modules = join(repository, "node_modules");
const ts = createRequire(join(repository, "package.json"))(
  "typescript",
) as typeof import("typescript");
const runTimeoutMs = 300_000;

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
    expect(visibleDifference(right, right, wrong, wrong)).toEqual({
      what: "GET /page answered 200",
      was: '{"hours":3}',
      is: '{"hours":0}',
    });
  });

  it("does not count an answer that differs from run to run without the bug", () => {
    const right = saw({ page: ["1"] });
    expect(
      visibleDifference(right, saw({ page: ["2"] }), saw({ page: ["3"] }), saw({ page: ["4"] })),
    ).toBe(undefined);
    // A difference that a second run with the bug does not repeat comes from the run, not from the bug.
    expect(visibleDifference(right, right, saw({ page: ["3"] }), right)).toBe(undefined);
  });
});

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
};
const handler = `import { json, timeEntriesIn } from "@apet97/clockify-addon-sdk/define";
import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

const DAY = 86_400_000;
const WEEK = { timeZone: "UTC", period: "week", weekStart: "MONDAY" } as const;

const handler: ViewHandler<"components.hours.views.lastWeek"> = async (ctx) => {
  const thisWeek = localPeriod(dayIn(ctx.now(), "UTC"), WEEK);
  const week = localPeriod(dayIn(Date.parse(thisWeek.start) - DAY, "UTC"), WEEK);
  const people = await ctx.clockify.users.list({ "include-roles": false, status: "ALL", "page-size": 200 });
  const lengths = new Map<string, number>();
  let longest = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, week, { userIds: people.map(({ id }) => id) })) {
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
    report = await checkPlantedBugs({ directory });
  }, runTimeoutMs);
  afterAll(() => rm(directory, { recursive: true, force: true }));

  const missed = (from: PlantedReport, bug: RegExp) =>
    from.missed.filter((item) => bug.test(item.bug));

  it("is reported for hours that are always 0, with the place and the hours that somebody would see", () => {
    expect(report.ok).toBe(false);
    const [zero] = missed(report, /3600` is always 0/);
    expect(zero.places).toEqual(["src/handlers/components.hours.views.lastWeek.ts:36"]);
    expect(zero.difference?.what).toBe("GET /api/last-week answered 200");
    expect(zero.difference?.is).toContain('"hours":0');
    expect(plantedLines(report).join("\n")).toMatch(
      /^warning E_PLANTED_BUG src\/handlers\/components\.hours\.views\.lastWeek\.ts:36: .* is always 0\. With it, GET \/api\/last-week answered 200: .* Compare the number with one that the test works out itself\.$/m,
    );
  });

  it("is reported for the wrong week, in the kit's helper and in the add-on's own arithmetic", () => {
    expect(missed(report, /^timeEntriesIn reads the period one week early/)).toHaveLength(1);
    expect(missed(report, /^`Date\.parse\(thisWeek\.start\) - DAY` is/)).toHaveLength(1);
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
    expect(verified.checks.find(({ id }) => id === "verify")?.ok).toBe(true);
    expect(verified.checks.find(({ id }) => id === "planted")).toMatchObject({
      ok: false,
      message: expect.stringContaining("timeEntriesIn reads the period one week early") as string,
    });
    expect(verified.ok).toBe(false);
  });

  it("leaves no copy behind", async () => {
    expect((await readdir(directory)).filter((name) => name.startsWith(".planted"))).toEqual([]);
  });

  it("is quiet about those bugs once the invariant compares the hours", async () => {
    await writeInvariants(lazyInvariants.replace("/* the strong check */", strongCheck));
    const strong = await checkPlantedBugs({ directory });
    expect(missed(strong, /always 0|one (?:day|week) early|Date\.parse|end of the list/)).toEqual(
      [],
    );
    expect(strong.noticed).toBeGreaterThan(report.noticed);
  });
});

/** The number of bugs in the add-on's own code that a report names. */
const codeBugs = (report: PlantedReport) =>
  [...report.missed, ...report.unseen].filter(({ kind }) => kind === "code").length;

describe("a test that does not run in a copy", () => {
  it("is named with its first failure, because no planted bug was tried on it", () => {
    const output = [
      "ok 1 - passes",
      "# Subtest: reads src",
      "not ok 2 - reads src",
      "  ---",
      "  error: |-",
      "    Expected values to be strictly equal:",
      "    ",
      "    38 !== 39",
      "    ",
      "  code: 'ERR_ASSERTION'",
    ].join("\n");
    const report: PlantedReport = {
      directory: ".",
      ok: true,
      tried: 0,
      noticed: 0,
      missed: [],
      unseen: [],
      unreached: [],
      skipped: [{ test: "tests/a.test.ts", output }],
      ms: 0,
    };
    expect(plantedLines(report)[0]).toMatch(
      /^warning E_PLANTED_TEST tests\/a\.test\.ts fails .* It failed in "reads src": Expected values to be strictly equal: 38 !== 39$/,
    );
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
