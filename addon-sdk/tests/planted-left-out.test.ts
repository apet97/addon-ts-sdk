import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { checkPlantedBugs } from "create-clockify-addon";
import { lazyProject } from "./lazy-addon";

/** The view gives two numbers of entries. Each file reads its own period, and no entry of the test is at its edges. */
const handler = `import { json } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";
import { fromAll } from "../lib/all.js";
import { fromNoon } from "../lib/noon.js";

const handler: ViewHandler<"views.lastWeek"> = async (ctx) =>
  json({ users: [], all: await fromAll(ctx), noon: await fromNoon(ctx) });
export default handler;
`;
const reader = (name: string, window: string, keep: string) => `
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
  return { entries, from: noon(week.start) };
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
  const { missed, unseen } = await checkPlantedBugs({ directory });
  const edges = (bugs: typeof missed) =>
    bugs
      .filter(({ bug }) => /starts exactly when/.test(bug))
      .map(({ places, bug, why }) => [
        places[0]!.split(":")[0],
        /period starts/.test(bug) ? "start" : "end",
        why?.replace(/ and one would.*/, ""),
      ])
      .toSorted();
  expect(edges(missed)).toEqual([
    ["src/lib/noon.ts", "end", "No test has an entry that starts at the instant the period ends."],
    [
      "src/lib/noon.ts",
      "start",
      "No test has an entry that starts at the first instant of the period.",
    ],
  ]);
  expect(edges(unseen)).toEqual([
    ["src/lib/all.ts", "end", "No test has an entry that starts at the instant the period ends,"],
    [
      "src/lib/all.ts",
      "start",
      "No test has an entry that starts at the first instant of the period,",
    ],
  ]);
}, 300_000);
