import { expect, it } from "vitest";
import { defineProjection } from "../src/define";
import { migrateProjections, type ProjectionFilter } from "../src/define/projections";
import { sql, type SqlDatabase } from "../src/stores/sql";

/** What a filter with hundreds of values reads from a projection. D1 takes 100 parameters in one statement. */
export function projectionRowTests(open: () => Promise<SqlDatabase>) {
  it("reads the rows of hundreds of people and projects that a filter names", async () => {
    const db = await open();
    const fields = ["projectId", "billable", "description"] as const;
    const chosen = defineProjection({
      name: "chosen",
      source: "timeEntries",
      fields,
      running: true,
    });
    await migrateProjections(db, "projection-rows", [chosen]);
    const people = Array.from({ length: 300 }, (_, index) => `person-${index}`);
    const texts = ['say "yes" \\ no', "it's 5 ☕"];
    await db.atomic(
      [...people, "somebody else"].map((userId, index) =>
        sql(
          "INSERT INTO chosen (workspace_id, id, user_id, started_at, project_id, billable, description, observed_at, gone) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)",
          [
            "W",
            `entry-${index}`,
            userId,
            index,
            index % 3 ? `project-${index}` : null,
            index % 2,
            texts[index] ?? "Work",
          ],
        ),
      ),
    );
    const read = async (where: ProjectionFilter<(typeof fields)[number]>["where"]) =>
      (
        await chosen.rows({ db, workspaceId: "W" }, { startedFrom: 0, startedBefore: 999, where })
      ).map(({ userId }) => userId);
    const projectId = [...people.map((_, index) => `project-${index}`), null];
    expect(await read({ userId: people })).toEqual(people);
    expect(await read({ userId: people, projectId, billable: true })).toEqual(
      people.filter((_, index) => index % 2),
    );
    expect(await read({ projectId: projectId.slice(0, 5) })).toEqual([
      people[1],
      people[2],
      people[4],
    ]);
    expect(await read({ billable: [true, false] })).toHaveLength(301);
    expect(await read({ description: texts })).toEqual(people.slice(0, 2));
  });
}
