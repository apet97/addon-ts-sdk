import { secret } from "@apet97/clockify-addon-sdk/ui/blocks";
import { form, html, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { text } from "@apet97/clockify-addon-sdk/define";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { importSubject } from "../lib/rows.js";
import { openMigration, type MigrationStatus } from "../lib/store.js";

const STATUSES: Readonly<Record<MigrationStatus, string>> = {
  read: "The source is read. Check the mapping, then preview the import.",
  previewed: "The import is previewed. Press Start to write it.",
  importing: "The import runs. You can close the page.",
  stopped: "The import stopped. Fix the cause, preview again and press Start.",
  imported: "The import is complete. Run the final check.",
  reconciling: "The final check runs.",
  checked: "The final check passed. Close the migration.",
};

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
        zone,
      ],
      submit: "Read Harvest",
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
        zone,
      ],
      submit: "Read CSV",
    }),
  ];
  if (migration) {
    // Each migration of one account runs on the same subject, so before the start it has the rows of the one before.
    const started =
      migration.status !== "read" && migration.status !== "previewed";
    const job = started
      ? await ctx.jobs.progress(importSubject(migration))
      : undefined;
    body.push(
      html`<h2>Migration from ${migration.source}</h2>
        <p>${STATUSES[migration.status]}</p>
        ${job ? html`<p>${job.done} of ${job.total ?? "?"} rows. ${job.message ?? ""}</p>` : ""}
        ${migration.stop ? html`<p>${migration.stop.code}: ${migration.stop.message}</p>` : ""}
        ${migration.locked ? html`<p>The mapping is locked.</p>` : ""}`,
      form({
        id: "mapping",
        action: "/actions/mapping",
        fields: [
          {
            ...text({
              id: "mapping",
              name: "Mapping (JSON)",
              value: JSON.stringify(migration.mapping),
              required: true,
            }),
            multiline: true,
          },
        ],
        submit: "Save mapping",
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
        </p>`,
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
        </p>`,
      );
  }
  return defineComponent({ ...page("components.migrate"), body })(ctx);
};
export default handler;
