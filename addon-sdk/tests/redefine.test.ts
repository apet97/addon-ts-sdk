import { describe, expect, it } from "vitest";
import { defineAddon, defineProjection, redefineAddon } from "../src/define";
import { sql } from "../src/stores/sql";
import { checkInvariants, formatInvariantReport, type InvariantWorld } from "../src/testing";
import { bareWorld } from "./bare-world";

const projection = defineProjection({ name: "entries", source: "timeEntries", running: false });
const addon = defineAddon({
  key: "redefine-fixture",
  name: "Redefine fixture",
  baseUrl: "https://redefine.example",
  store: "sqlite",
  migrations: [
    { version: 1, statements: ["CREATE TABLE notes (workspace_id TEXT NOT NULL, body TEXT)"] },
    { version: 2, statements: ["ALTER TABLE notes ADD COLUMN author TEXT DEFAULT 'nobody'"] },
  ],
  projections: [projection],
});

/** One short run. checkInvariants adds the rule that the table of the projection equals the entries in Clockify. */
const run = {
  ...bareWorld,
  runs: 1,
  length: 1,
  steps: [{ name: "nothing happens", run: () => undefined }],
  invariants: [],
};
const notes = (world: InvariantWorld) => world.db.run(sql("SELECT * FROM notes"));

describe("an add-on with a projection, defined again", { timeout: 60_000 }, () => {
  it("runs its jobs through the wrapper of a tool, and keeps the parts that did not change", async () => {
    const { jobs = {}, webhooks } = addon.definition;
    const ran: string[] = [];
    const watched = redefineAddon(addon, {
      jobs: Object.fromEntries(
        Object.entries(jobs).map(([name, job]) => [
          name,
          { ...job, run: (ctx) => (ran.push(name), job.run?.(ctx)) },
        ]),
      ),
    });
    expect(watched.definition.webhooks).toEqual(webhooks);
    expect((await watched.compile()).manifest).toEqual((await addon.compile()).manifest);

    const report = await checkInvariants({ ...run, addon: watched });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(ran).toContain(projection.job);
  });

  it("is refused by defineAddon, which names the function for it", () => {
    expect(() => defineAddon({ ...addon.definition } as never)).toThrow(
      "Projection entries owns the job projection.entries. Rename the other. To change a compiled add-on, call redefineAddon.",
    );
  });

  it("can be the earlier release of an upgrade", async () => {
    const report = await checkInvariants({
      ...run,
      addon,
      upgrade: {
        from: 1,
        before: (world) =>
          world.db.run(
            sql("INSERT INTO notes (workspace_id, body) VALUES (?, ?)", [
              world.workspaceId,
              "kept",
            ]),
          ),
        invariants: [
          {
            name: "the note of the earlier release is there",
            check: async (world) => {
              const kept = await notes(world);
              world.compared(kept.length, "a note of the earlier release");
              expect(kept).toMatchObject([{ body: "kept", author: "nobody" }]);
            },
          },
        ],
      },
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
  });
});
