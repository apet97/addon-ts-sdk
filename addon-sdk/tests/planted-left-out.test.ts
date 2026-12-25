import { spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { checkPlantedBugs } from "create-clockify-addon";
import { lazyProject } from "./lazy-addon";

/** The view gives four numbers of entries. Each file reads its own period, and no entry of the test is at its edges. */
const handler = `import { json } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";
import { fromAll } from "../lib/all.js";
import { fromNoon } from "../lib/noon.js";
import { nights } from "../lib/nights.js";
import { unused } from "../lib/unused.js";

const handler: ViewHandler<"views.lastWeek"> = async (ctx) =>
  json({ users: [], all: await fromAll(ctx), noon: await fromNoon(ctx), nights: await nights(ctx), unused: await unused(ctx) });
export default handler;
`;
const reader = (name: string, window: string, keep: string, given = "entries") => `
import { timeEntriesIn } from "@apet97/clockify-addon-sdk/define";
import { localPeriod } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

export async function ${name}(ctx: Parameters<ViewHandler<"views.lastWeek">>[0]) {
  const week = localPeriod(new Date(ctx.now() - 7 * 86_400_000).toISOString().slice(0, 10), {
    timeZone: "UTC",
    period: "week",
    weekStart: "MONDAY",
  });
  const noon = (day: string) => day.slice(0, 10) + "T12:00:00Z";
  let entries = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, ${window}, { types: "all" }))
    if (${keep}) entries++;
  return { entries: ${given}, from: noon(week.start) };
}
`;

it("asks for no entry that the add-on leaves out itself, and still asks for one that it shows", async () => {
  const directory = await lazyProject({ "views.lastWeek": handler });
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "src/lib"), { recursive: true });
  await writeFile(
    join(directory, "src/lib/all.ts"),
    reader(
      "fromAll",
      '{ start: "2000-01-01T00:00:00Z", end: "2100-01-01T00:00:00Z" }',
      "entry.timeInterval.start >= week.start && entry.timeInterval.start < week.end",
    ),
  );
  await writeFile(
    join(directory, "src/lib/noon.ts"),
    reader("fromNoon", "{ start: noon(week.start), end: noon(week.end) }", "entry.id"),
  );
  // Nobody sees what this one reads, as when only a lost answer needs it. So an entry that changes nothing proves nothing.
  await writeFile(
    join(directory, "src/lib/unused.ts"),
    reader(
      "unused",
      "{ start: noon(week.start), end: noon(week.end) }",
      "entry.id",
      "ctx.now() < 9 ? entries : 0",
    ),
  );
  // One test has an entry with this text and length, on another day than the edges. A plain entry there proves nothing.
  await writeFile(
    join(directory, "src/lib/nights.ts"),
    reader(
      "nights",
      "{ start: noon(week.start), end: noon(week.end) }",
      'entry.description === "Night" && entry.timeInterval.duration === "PT30M"',
    ),
  );
  await writeFile(
    join(directory, "tests/nights.test.ts"),
    `import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";
test("counts a night", async (t) => {
  const twin = await startTwin(t, { now: "2026-06-17T09:00:00Z" });
  const times = { start: "2026-06-10T22:00:00Z", end: "2026-06-10T22:30:00Z" };
  await twin.user("POST", "/time-entries", { ...times, description: "Night" });
  const { body } = await twin.call("/api/last-week");
  assert.equal(body.nights.entries, 1);
});
`,
  );
  const { missed, unseen } = await checkPlantedBugs({ directory });
  const edges = (bugs: typeof missed) =>
    bugs
      .filter(({ bug }) => /starts exactly when/.test(bug))
      .map(({ places, bug, why }) => [
        places[0]!.split(":")[0],
        /period starts/.test(bug) ? "start" : "end",
        why?.replace(/ (?:and one would|No test (?:shows|runs)) .*/, ""),
      ])
      .toSorted();
  /** The files with a bug at an edge that counts as missed, with whether the message says that nobody sees the entries. */
  const unshown = missed
    .filter(({ bug, why }) => /starts exactly when/.test(bug) && why)
    .map(({ places, why }) => [
      places[0]!.split(":")[0],
      /No test shows what the add-on does with the entries/.test(why!),
    ]);
  expect(unshown.toSorted()).toEqual([
    ["src/lib/nights.ts", false],
    ["src/lib/nights.ts", false],
    ["src/lib/noon.ts", false],
    ["src/lib/noon.ts", false],
    ["src/lib/unused.ts", true],
    ["src/lib/unused.ts", true],
  ]);
  // The text belongs to a bug at an edge only, and only to the reader whose entries inside the period were seen.
  const leftOut = unseen.filter(({ why }) => why?.includes("the add-on leaves it out"));
  expect(new Set(leftOut.map(({ places }) => places[0]!.split(":")[0]))).toEqual(
    new Set(["src/lib/all.ts"]),
  );
  expect(leftOut.filter(({ bug }) => !/starts exactly when|in UTC/.test(bug))).toEqual([]);
  expect(edges(missed)).toEqual([
    [
      "src/lib/nights.ts",
      "end",
      "No test has an entry that starts at the instant the period ends.",
    ],
    [
      "src/lib/nights.ts",
      "start",
      "No test has an entry that starts at the first instant of the period.",
    ],
    ["src/lib/noon.ts", "end", "No test has an entry that starts at the instant the period ends."],
    [
      "src/lib/noon.ts",
      "start",
      "No test has an entry that starts at the first instant of the period.",
    ],
    [
      "src/lib/unused.ts",
      "end",
      "No test has an entry that starts at the instant the period ends.",
    ],
    [
      "src/lib/unused.ts",
      "start",
      "No test has an entry that starts at the first instant of the period.",
    ],
  ]);
  // The message holds the entry to save, at the edge that this run read, and the call that shows it.
  const examplesOf = (what: RegExp) =>
    missed.flatMap(({ bug, example }) => (what.test(bug) && example ? [example] : [])).toSorted();
  const examples = examplesOf(/starts exactly when/);
  expect(examples).toEqual(
    ["has an", "has an", "has an", "has no", "has no", "has no"].map(
      (what) =>
        expect.stringMatching(
          new RegExp(
            `^In a test: const twin = await startTwin\\(t, \\{"now":"[^"]+"(?:,"timeZone":"[^"]+")?\\}\\); await twin\\.user\\("POST", "/time-entries", \\{"start":"[-\\d]{10}T12:00:00Z","end":"[-\\d]{10}T13:00:00Z","description":"Edge"\\}\\); const \\{ body \\} = await twin\\.call\\("/api/last-week"\\); .*: the period ${what} entry that starts there\\.$`,
          ),
        ) as string,
    ),
  );
  // A timer starts inside the period and has no end.
  for (const example of examplesOf(/running timer/))
    expect(example).toMatch(
      /^In a test: const twin = await startTwin\(t, \{[^}]+\}\); await twin\.user\("POST", "\/time-entries", \{"start":"[-\d]{10}T[:\d]{8}Z","description":"Edge"\}\); /,
    );
  expect(edges(unseen)).toEqual([
    ["src/lib/all.ts", "end", "No test has an entry that starts at the instant the period ends,"],
    [
      "src/lib/all.ts",
      "start",
      "No test has an entry that starts at the first instant of the period,",
    ],
  ]);
}, 300_000);

it("gives lines of a test that compile, pass on the right add-on and fail with the bug", async () => {
  const directory = await lazyProject({
    "views.lastWeek": `import { json } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";
import { fromNoon } from "../lib/noon.js";

const handler: ViewHandler<"views.lastWeek"> = async (ctx) => json({ users: [], noon: await fromNoon(ctx) });
export default handler;
`,
  });
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "src/lib"), { recursive: true });
  await writeFile(
    join(directory, "src/lib/noon.ts"),
    // Ten weeks earlier no test has any entry, and no timer either.
    reader("fromNoon", "{ start: early(week.start), end: early(week.end) }", "entry.id").replace(
      "  let entries",
      "  const early = (day: string) => new Date(Date.parse(noon(day)) - 70 * 86_400_000).toISOString();\n  let entries",
    ),
  );
  const kinds = [
    { bug: /when the period starts/, more: 1 },
    { bug: /when the period ends/, more: 0 },
    { bug: /running timer/, more: 0 },
  ];
  const { missed } = await checkPlantedBugs({ directory });
  for (const [index, { bug, more }] of kinds.entries()) {
    expect(missed.map(({ bug: text, example }) => [text, Boolean(example)])).toContainEqual([
      expect.stringMatching(bug),
      true,
    ]);
    const { example } = missed.find((one) => bug.test(one.bug) && one.example)!;
    const [, start, rest] =
      /^In a test: (const twin = .*?\);) (.*;) Compare body with the right answer: /.exec(
        example!,
      )!;
    await writeFile(
      join(directory, `tests/pasted-${index}.test.ts`),
      `import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";
test("pasted", async (t) => {
  ${start}
  const before = (await twin.call("/api/last-week")).body.noon.entries;
  ${rest}
  assert.equal(body.noon.entries, before + ${more});
});
`,
    );
  }
  const types = spawnSync("npx", ["tsc", "--noEmit"], { cwd: directory, encoding: "utf8" });
  expect(types.stdout).toBe("");
  expect(types.status).toBe(0);
  const again = await checkPlantedBugs({ directory });
  // A test that fails on the right add-on takes no part.
  expect(again.skipped).toEqual([]);
  const left = [...again.missed, ...again.unseen, ...again.undecided].map(({ bug }) => bug);
  for (const { bug } of kinds) expect(left.filter((text) => bug.test(text))).toEqual([]);
}, 400_000);

it("asks for the entry when code that no test runs can use what the view leaves out", async () => {
  const directory = await lazyProject({
    "views.lastWeek": `import { json } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";
import { inner } from "../lib/inner.js";
import { either } from "../lib/either.js";
import { readAgain } from "../lib/again.js";

const handler: ViewHandler<"views.lastWeek"> = async (ctx) => {
  if (ctx.now() < 9) return json({ users: [], again: await readAgain(ctx) });
  return json({ users: [], inner: await inner(ctx), either: await either(ctx) });
};
export default handler;
`,
  });
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const lib = join(directory, "src/lib");
  await mkdir(lib, { recursive: true });
  const imports = `import type { ViewHandler } from "../generated/handlers.js";
type Ctx = Parameters<ViewHandler<"views.lastWeek">>[0];
`;
  /** Reads from noon to noon. The entries at the two instants are in the list or not, which only its users decide. */
  const list = `import { timeEntriesIn } from "@apet97/clockify-addon-sdk/define";
${imports}
export const noon = (ctx: Ctx, days: number) =>
  new Date(ctx.now() - days * 86_400_000).toISOString().slice(0, 10) + "T12:00:00Z";
export async function list(ctx: Ctx) {
  const starts: string[] = [];
  const window = { start: noon(ctx, 9), end: noon(ctx, 0) };
  for await (const entry of timeEntriesIn(ctx.clockify, window, { types: "all" }))
    starts.push(new Date(entry.timeInterval.start).toISOString());
  return starts;
}
`;
  const between = `const between = starts.filter(
    (start) => Date.parse(start) > Date.parse(noon(ctx, 9)) && Date.parse(start) < Date.parse(noon(ctx, 0)),
  );`;
  await writeFile(join(lib, "shared.ts"), list);
  await writeFile(
    join(lib, "inner.ts"),
    `${imports}import { list, noon } from "./shared.js";
export async function inner(ctx: Ctx) {
  const starts = await list(ctx);
  ${between}
  return between.length;
}
`,
  );
  await writeFile(
    join(lib, "again.ts"),
    `${imports}import { list } from "./shared.js";
export async function readAgain(ctx: Ctx) {
  const starts = await list(ctx);
  return starts.length;
}
`,
  );
  // One user only, and one of its branches gives everything that it read.
  await writeFile(
    join(lib, "either.ts"),
    `${list}
export async function either(ctx: Ctx) {
  const starts = await list(ctx);
  if (ctx.now() < 9) return starts.length;
  ${between}
  return between.length;
}
`,
  );
  const { missed, unseen } = await checkPlantedBugs({ directory });
  const edge = /starts exactly when/;
  expect(unseen.filter(({ bug }) => edge.test(bug))).toEqual([]);
  const named = missed
    .filter(({ bug, why }) => edge.test(bug) && why)
    .map(({ places, why }) => [
      places[0]!.split(":")[0],
      /can also reach (.*?), and no test/i.exec(why!)?.[1],
    ])
    .toSorted();
  const shared = ["src/lib/shared.ts", expect.stringMatching(/src\/lib\/again\.ts:5 /)];
  const either = [
    "src/lib/either.ts",
    expect.stringMatching(/src\/lib\/either\.ts:17 `return starts\.length;`/),
  ];
  expect(named).toEqual([either, either, shared, shared]);
}, 300_000);
