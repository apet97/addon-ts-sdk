import { spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { checkPlantedBugs } from "create-clockify-addon";
import { reader } from "./entry-reader";
import { lazyProject } from "./lazy-addon";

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
