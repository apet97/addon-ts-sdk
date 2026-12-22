// Every field of the replies, the page and the final check of a CSV import, compared with the CSV the test wrote and
// the twin's own records, and planted changes that each break that comparison.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addon as shipped } from "../src/generated/addon.js";
import {
  csvRows,
  lab,
  plantedAddon,
  MEMBER,
  OWNER,
  JOINED_PROJECT,
  PUBLIC_PROJECT,
  type LabOptions,
} from "./lab.js";

const ROWS = 6;

/** The text of a page, without tags. */
const pageText = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replace(/\s+/g, " ");

async function checkOutputs(addon: NonNullable<LabOptions["addon"]>) {
  await using run = await lab({ addon });
  const { csv, facts } = csvRows(ROWS, "Out", "o");
  const projects = [JOINED_PROJECT, PUBLIC_PROJECT].map(({ id, name }) => ({
    key: name.toLowerCase(),
    id,
    name,
  }));
  const page = async () =>
    pageText(
      await (
        await run.clock.sendComponent("/components/migrate", { role: "admin" })
      ).text(),
    );

  const read = await run.post("/actions/read", { csv });
  const migrationId = String(read.migrationId);
  assert.deepEqual(read, {
    status: "read",
    migrationId,
    source: "csv",
    entries: ROWS,
    skipped: 0,
    people: [
      { id: OWNER.email, name: "Mock User", email: OWNER.email },
      { id: MEMBER.email, name: MEMBER.name, email: MEMBER.email },
    ],
    projects: projects.map(({ key, name }) => ({ id: key, name })),
    mapping: {
      revision: 0,
      people: { [OWNER.email]: OWNER.id, [MEMBER.email]: MEMBER.id },
      projects: Object.fromEntries(projects.map(({ key, id }) => [key, id])),
    },
  });
  assert.match(
    await page(),
    /Migration from csv The source is read\. Check the mapping, then preview the import\./,
  );

  const preview = await run.post("/actions/preview");
  // Every row is new, and the rows of one person on one project make one rate stream.
  const pairs = new Set(
    facts.filter((f) => f.project).map((f) => `${f.project}/${f.userId}`),
  );
  assert.deepEqual(preview, {
    status: "previewed",
    digest: preview.digest,
    at: preview.at,
    write: ROWS,
    writtenEarlier: 0,
    changedSinceImport: 0,
    skipped: 0,
    leftOut: [],
    blockers: [],
    createProjects: [],
    rateStreams: pairs.size,
  });
  assert.match(String(preview.digest), /^[0-9a-f]{64}$/);
  assert.match(
    await page(),
    new RegExp(
      `${ROWS} rows to write, 0 written by an earlier migration, 0 changed since an earlier import, 0 skipped\\. .*Nothing blocks the import\\.`,
    ),
  );

  const started = await run.post("/actions/start", { digest: preview.digest });
  assert.equal(started.status, "started", JSON.stringify(started));
  const imported = await run.settled(String(started.subjectId));
  assert.equal(imported.status, "imported");
  // The page shows the stage, the progress of the import, the lock and the mapping the read suggested.
  assert.ok(
    (await page()).includes(
      `Migration from csv The import is complete. Run the final check. ${ROWS} of ${ROWS} rows. The import is complete. The mapping is locked. Mapping (JSON) (required) ${JSON.stringify(read.mapping)}`,
    ),
    await page(),
  );
  const checked = await run.check();
  // The totals from the CSV itself: whole seconds per row, and the billable rows at their rates.
  const seconds = facts.reduce(
    (sum, f) => sum + Math.round((f.end - f.start) / 1000),
    0,
  );
  const cents = facts.reduce(
    (sum, f) =>
      sum +
      (f.billable && f.hourlyCents
        ? Math.round((f.hourlyCents * (f.end - f.start)) / 3_600_000)
        : 0),
    0,
  );
  const report = checked.report!;
  assert.deepEqual(
    {
      status: report.status,
      compared: report.compared,
      refused: report.refused,
      missing: report.missing,
      expected: report.expected,
      actual: report.actual,
      issueCount: report.issueCount,
      issues: report.issues,
    },
    {
      status: "passed",
      compared: ROWS,
      refused: 0,
      missing: 0,
      expected: { seconds, billableCents: cents },
      actual: { seconds, billableCents: cents },
      issueCount: 0,
      issues: [],
    },
  );
  assert.match(
    await page(),
    new RegExp(
      `The final check passed\\. Close the migration\\. .*Final check passed: ${ROWS} compared, 0 missing, 0 refused\\. Expected ${seconds} s and ${cents} cents; found ${seconds} s and ${cents} cents\\.`,
    ),
  );
  assert.deepEqual(await run.press("/actions/close"), {
    status: "closed",
    migrationId,
    reason: "COMPLETE",
  });
  assert.doesNotMatch(await page(), /Migration from/);
}

test("the replies, the page and the final check say what the CSV and Clockify hold", () =>
  checkOutputs(shipped));

for (const [why, file, original, replacement] of [
  [
    "counts skipped rows as entries",
    "handlers/actions.read.ts",
    "entries: snapshot.entries.length,",
    "entries: snapshot.entries.length + snapshot.skipped.length + 1,",
  ],
  [
    "leaves the people's mapping out",
    "handlers/actions.read.ts",
    "      people: {\n        ...suggested.people,",
    "      people: {\n        ...{},",
  ],
  [
    "previews every row as written earlier",
    "handlers/actions.preview.ts",
    "writtenEarlier: plan.writtenEarlier,",
    "writtenEarlier: rows(plan).length,",
  ],
  [
    "shows the preview's skipped rows as changed",
    "handlers/components.migrate.ts",
    "${migration.preview.changedSinceImport} changed",
    "${migration.preview.skipped + 1} changed",
  ],
  [
    "shows the found seconds as the expected ones",
    "handlers/components.migrate.ts",
    "${migration.report.actual.seconds} s and\n          ${migration.report.actual.billableCents} cents.",
    "${migration.report.expected.seconds + 1} s and\n          ${migration.report.actual.billableCents} cents.",
  ],
  [
    "counts a second's fraction twice in the final check",
    "lib/engine.ts",
    "    expected.seconds += seconds(source);",
    "    expected.seconds += seconds(source) + 1;",
  ],
  [
    "closes a checked migration as partial",
    "handlers/components.migrate.actions.close.ts",
    '? "COMPLETE"',
    '? "PARTIAL"',
  ],
] as const)
  test(`a kit that ${why} fails the output check`, async () => {
    await using planted = await plantedAddon(file, original, replacement);
    await assert.rejects(checkOutputs(planted.addon), assert.AssertionError);
  });
