import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkAddonScopes, generateFromSpec } from "create-clockify-addon";
import { expect, it, onTestFinished } from "vitest";

const repository = resolve(import.meta.dirname, "../..");

it("takes a column of whole numbers as a count, and one that can hold a fraction as a limit in hours", async () => {
  const refused = {
    real: "row.max_hours * HOUR",
    // This name is a whole number in one table only.
    size: "row.size * HOUR",
    // An action takes `pause` as a number, which can have a fraction, and SQLite stores it in an INTEGER column too.
    pause: "row.pause * HOUR",
    elsewhere: "row.length * row.limit_hours * HOUR",
  };
  const accepted = {
    tries: "(attempts - QUICK_TRIES + 1) * HOUR",
    row: "row.attempts * 60 * 60 * 1000",
    driver: "Number(row.attempts) * HOUR",
    camel: "row.lateTries * HOUR",
    added: "row.late_tries * HOUR",
  };
  const jobs = { ...refused, ...accepted };
  const directory = await mkdtemp(join(tmpdir(), "whole-columns-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({
    directory,
    spec: {
      specVersion: 2,
      key: "whole-columns",
      name: "Whole columns",
      description: "Waits longer after each try.",
      runtime: "node",
      store: "sqlite",
      actions: {
        save: { body: { pause: "number" }, calledBy: "The company's own server calls it." },
      },
      jobs: Object.fromEntries(Object.keys(jobs).map((id) => [id, { every: "hour" }])),
      migrations: [
        {
          version: 1,
          statements: [
            "CREATE TABLE tries (workspace_id TEXT NOT NULL, id TEXT, attempts INTEGER NOT NULL DEFAULT 0, max_hours REAL, size INTEGER, pause INTEGER, PRIMARY KEY (workspace_id, id))",
            "CREATE TABLE rules (workspace_id TEXT PRIMARY KEY, size REAL)",
            "ALTER TABLE tries ADD COLUMN late_tries INTEGER",
          ],
        },
      ],
    } as never,
  });
  await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "junction");
  for (const [id, wait] of Object.entries(jobs))
    await writeFile(
      join(directory, `src/handlers/jobs.${id}.ts`),
      `import type { JobHandler } from "../generated/handlers.js";
const HOUR = 3_600_000;
const QUICK_TRIES = 12;
type Row = Record<"attempts" | "lateTries" | "late_tries" | "limit_hours" | "max_hours" | "pause" | "size" | "length", number>;
const due = (row: Row, since: number, attempts = row.attempts) =>
  since >= ${wait} || attempts > QUICK_TRIES;
const handler: JobHandler<"jobs.${id}"> = async (ctx) => due({} as Row, ctx.now());
export default handler;
`,
    );
  const { findings } = await checkAddonScopes({ directory });
  expect(
    findings.filter(({ code }) => code === "E_HOURS_FRACTION").map(({ item }) => item),
  ).toEqual(Object.keys(refused).map((id) => `jobs.${id}`));
}, 300_000);
