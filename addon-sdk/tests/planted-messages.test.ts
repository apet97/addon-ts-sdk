import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { checkPlantedBugs } from "create-clockify-addon";
import { unreachedText } from "../../create-clockify-addon/src/planted/helpers.mjs";
import { reader } from "./entry-reader";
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

it("gives the lines of a test also for an entry that the add-on leaves out itself, and says when no test shows the entries", async () => {
  const directory = await lazyProject({ "views.lastWeek": handler });
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "src/lib"), { recursive: true });
  // It reads all time and picks its week afterwards, so an entry at the edge of the period changes nothing.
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
  // Nobody sees what this one reads, as when only a lost answer needs it.
  await writeFile(
    join(directory, "src/lib/unused.ts"),
    reader(
      "unused",
      "{ start: noon(week.start), end: noon(week.end) }",
      "entry.id",
      "ctx.now() < 9 ? Number(entries > 5) : 0",
    ),
  );
  // One test has an entry with this text and length, on another day than the edges. The view shows no other entry.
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
        why?.replace(/ No test (?:shows|runs) .*/, ""),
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
    ["src/lib/all.ts", false],
    ["src/lib/all.ts", false],
    ["src/lib/nights.ts", false],
    ["src/lib/nights.ts", false],
    ["src/lib/noon.ts", false],
    ["src/lib/noon.ts", false],
    ["src/lib/unused.ts", true],
    ["src/lib/unused.ts", true],
  ]);
  // The code beside the read that no test runs could be the only user of the entries.
  const beside = missed.filter(({ why }) => why?.includes("in the same file"));
  expect(new Set(beside.map(({ places }) => places[0]!.split(":")[0]))).toEqual(
    new Set(["src/lib/unused.ts"]),
  );
  expect(beside[0]!.why).toMatch(
    /No test runs src\/lib\/unused\.ts:\d+ `entries > 5` in the same file\. If that code uses the entries, test it\.$/,
  );
  expect(edges(unseen)).toEqual([]);
  expect(edges(missed)).toEqual([
    ["src/lib/all.ts", "end", "No test has an entry that starts at the instant the period ends."],
    [
      "src/lib/all.ts",
      "start",
      "No test has an entry that starts at the first instant of the period.",
    ],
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
    missed.flatMap(({ bug, example }) => (what.test(bug) && example ? [example] : []));
  const examples = examplesOf(/starts exactly when/);
  // The window of all time, not the week that the add-on picks from it.
  expect(
    examples.filter((text) => /"start":"2(?:000|100)-01-01T00:00:00Z"/.test(text)),
  ).toHaveLength(2);
  // Which test file read the period first decides the clock, so the order of the messages says nothing.
  const line =
    /^In a test: const twin = await startTwin\(t, \{"now":"[^"]+"(?:,"timeZone":"[^"]+")?\}\); await twin\.user\("POST", "\/time-entries", \{"start":"[-\d]{10}T(?:00|12):00:00Z","end":"[-\d]{10}T(?:01|13):00:00Z","description":"Edge"\}\); const \{ body \} = await twin\.call\("\/api\/last-week"\); .*: the period (has an|has no) entry that starts there\.$/;
  expect(examples.map((text) => line.exec(text)?.[1] ?? text).toSorted()).toEqual([
    ...Array<string>(4).fill("has an"),
    ...Array<string>(4).fill("has no"),
  ]);
  // A timer starts inside the period and has no end.
  for (const example of examplesOf(/running timer/))
    expect(example).toMatch(
      /^In a test: const twin = await startTwin\(t, \{[^}]+\}\); await twin\.user\("POST", "\/time-entries", \{"start":"[-\d]{10}T[:\d]{8}Z","description":"Edge"\}\); /,
    );
}, 300_000);

it("names the call that tries a lost answer, only beside a write that looks for its own entry", () => {
  const unreached = [{ place: "src/lib/save.ts:7", code: "found.length > 0" }];
  const text = (source: string) => unreachedText("No test", unreached, source);
  expect(text("await runWrite(ctx, write)")).toContain(
    'twin.clock.inject({ kind: "disconnect-after-write", caller: "addon", remaining: 1 })',
  );
  expect(text("await list(ctx)")).toBe(
    " No test runs src/lib/save.ts:7 `found.length > 0` in the same file. If that code uses the entries, test it.",
  );
  expect(unreachedText("No test", [], "await runWrite(ctx, write)")).toBe("");
});
