import {
  date,
  form,
  hidden,
  html,
  secret,
  table,
  type Column,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import { text } from "@apet97/clockify-addon-sdk/define";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { importSubject } from "../lib/rows.js";
import type { SourceSkip } from "../lib/source.js";
import {
  openMigration,
  snapshotMeta,
  type MigrationStatus,
} from "../lib/store.js";

const STATUSES: Readonly<Record<MigrationStatus, string>> = {
  read: "The source is read. Check the mapping, then preview the import.",
  previewed: "The import is previewed. Press Start to write it.",
  importing: "The import runs. You can close the page.",
  stopped: "The import stopped. Fix the cause, preview again and press Start.",
  imported: "The import is complete. Run the final check.",
  reconciling: "The final check runs.",
  checked: "The final check passed. Close the migration.",
};

/** The most left-out rows that the page names. */
const MAX_LEFT_OUT = 200;

/** Why the read or the preview leaves a row out. The read of a CSV file gives a sentence instead. */
const LEFT_OUT: Readonly<Record<string, string>> = {
  PERSON_SKIPPED: "The mapping skips this person.",
  DUPLICATE_IN_SOURCE:
    "The same person, project, note and times as another row. A different rate or billable state does not count.",
  CHANGED_SINCE_IMPORT:
    "An earlier import wrote another row under this ID. That entry stays as it is.",
  STARTS_LATER:
    "It starts after the source was read, so the import could not keep its rate. Read the source again later.",
  SKIPPED_RUNNING_TIMER: "The timer still runs.",
  SKIPPED_CORRECTION: "A correction: it has no time.",
  SKIPPED_MISSING_INFORMATION: "It has no person, project or valid date.",
  SKIPPED_TODAY_OR_LATER: "It is dated today or later. Read it another day.",
  SKIPPED_UNKNOWN_BILLABLE: "Harvest does not say whether it is billable.",
  SKIPPED_UNKNOWN_START: "Its start time cannot be read.",
};

const LEFT_OUT_COLUMNS: readonly Column<SourceSkip>[] = [
  { label: "Row ID", value: (row) => row.id, rowHeader: true },
  { label: "Why", value: (row) => LEFT_OUT[row.reason] ?? row.reason },
];

const zone = text({
  id: "timeZone",
  name: "Time zone",
  value: "UTC",
  required: true,
});

const handler: ComponentHandler<"components.migrate"> = async (ctx) => {
  const migration = (await openMigration(ctx.storage))?.value;
  const body = [
    html`<p>
      Read Harvest or a CSV file, map people and projects, preview, then start.
      The import continues after a restart and never writes a row twice.
    </p>`,
    form({
      id: "harvest",
      action: "/actions/read",
      fields: [
        text({
          id: "accountId",
          name: "Harvest account ID",
          value: "",
          required: true,
        }),
        secret({
          id: "token",
          name: "Harvest personal access token",
          set: false,
        }),
        date({
          id: "from",
          name: "First day",
          description:
            "Leave both days empty to read everything, up to 20,000 entries. Read a larger account in parts.",
        }),
        date({ id: "to", name: "Last day" }),
        zone,
      ],
      submit: "Read Harvest",
      values: {},
    }),
    form({
      id: "csv",
      action: "/actions/read",
      fields: [
        {
          ...text({
            id: "csv",
            name: "CSV text",
            value: "",
            required: true,
            description:
              "Columns: id, person, email, project, notes, start, end, duration, billable, billable_rate, cost_rate.",
          }),
          multiline: true,
        },
        text({
          id: "account",
          name: "Name of the list",
          value: "",
          description:
            "An ID counts once in all files with the same name. Give a file that uses the IDs of another file again its own name. Keep the name when you read a file again: under another name its rows are written again.",
        }),
        zone,
      ],
      submit: "Read CSV",
      values: {},
    }),
  ];
  if (migration) {
    // Each migration of one account runs on the same subject, so before the start it has the rows of the one before.
    const started =
      migration.status !== "read" && migration.status !== "previewed";
    const job = started
      ? await ctx.jobs.progress(importSubject(migration))
      : undefined;
    // Another admin can read or preview another source while this page is open, so a form names what the page shows.
    const shown = hidden({ id: "migrationId", value: migration.id });
    const { skipped, skippedCount } = await snapshotMeta(
      ctx.storage,
      migration.id,
    );
    body.push(
      html`<h2>Migration from ${migration.source}</h2>
        <p>${STATUSES[migration.status]}</p>
        ${job ? html`<p>${job.done} of ${job.total ?? "?"} rows. ${job.message ?? ""}</p>` : ""}
        ${migration.stop ? html`<p>${migration.stop.code}: ${migration.stop.message}</p>` : ""}
        ${migration.lent && migration.status !== "importing" ? html`<p>${migration.lent.who} still has a rate of the import, because Clockify did not take the own one. The next start or Close gives it back.</p>` : ""}
        ${migration.ratesLeft ? html`<p>Somebody changed these rates in Clockify during the import, so they stay as they are: ${migration.ratesLeft.join(", ")}.</p>` : ""}
        ${migration.locked ? html`<p>The mapping is locked.</p>` : ""}`,
    );
    if (skippedCount)
      body.push(
        table({
          caption: `Rows that the read left out: ${skippedCount}`,
          rows: skipped.slice(0, MAX_LEFT_OUT),
          total: skippedCount,
          key: (row) => row.id + row.reason,
          empty: "",
          columns: LEFT_OUT_COLUMNS,
        }),
      );
    body.push(
      form({
        id: "mapping",
        action: "/actions/mapping",
        fields: [
          shown,
          {
            ...text({
              id: "mapping",
              name: "Mapping (JSON)",
              value: "",
              required: true,
            }),
            multiline: true,
          },
        ],
        submit: "Save mapping",
        values: { mapping: JSON.stringify(migration.mapping) },
      }),
      form({
        id: "preview",
        action: "/actions/preview",
        fields: [],
        submit: "Preview import",
      }),
    );
    if (migration.preview)
      body.push(
        html`<p>
          ${migration.preview.write} rows to write,
          ${migration.preview.writtenEarlier} written by an earlier migration,
          ${migration.preview.changedSinceImport} changed since an earlier
          import, ${migration.preview.skipped} skipped.
          ${migration.preview.createProjects.length ? `The import creates these projects: ${migration.preview.createProjects.join(", ")}.` : ""}
        </p>`,
        table({
          caption: `Rows that the preview leaves out (the first ${MAX_LEFT_OUT})`,
          rows: migration.preview.leftOut ?? [],
          key: (row) => row.id,
          empty: "The preview leaves no row out.",
          columns: LEFT_OUT_COLUMNS,
        }),
        table({
          caption: "Blockers",
          rows: migration.preview.blockers,
          key: (blocker) => blocker.code + blocker.message,
          empty: "Nothing blocks the import.",
          columns: [
            {
              label: "Code",
              value: (blocker) => blocker.code,
              rowHeader: true,
            },
            { label: "What to do", value: (blocker) => blocker.message },
          ],
        }),
      );
    if (migration.preview && migration.status === "previewed")
      body.push(
        form({
          id: "start",
          action: "/actions/start",
          fields: [hidden({ id: "digest", value: migration.preview.digest })],
          submit: "Start",
        }),
      );
    if (migration.status === "imported" || migration.status === "checked")
      body.push(
        form({
          id: "reconcile",
          action: "/actions/reconcile",
          fields: [],
          submit: "Compare with the source",
        }),
      );
    if (migration.report)
      body.push(
        html`<p>
          Final check ${migration.report.status}: ${migration.report.compared}
          compared, ${migration.report.missing} missing,
          ${migration.report.refused} refused. Expected
          ${migration.report.expected.seconds} s and
          ${migration.report.expected.billableCents} cents; found
          ${migration.report.actual.seconds} s and
          ${migration.report.actual.billableCents} cents.
          ${migration.report.changedSinceImport ? `${migration.report.changedSinceImport} rows were not written, because an earlier import wrote another row under the same ID.` : ""}
        </p>`,
      );
    body.push(
      form({
        id: "close",
        action: "/actions/close",
        fields: [shown],
        submit: "Close",
      }),
    );
  }
  return defineComponent({ ...page("components.migrate"), body })(ctx);
};
export default handler;
