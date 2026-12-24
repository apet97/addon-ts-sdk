import {
  form,
  hidden,
  html,
  table,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import {
  database,
  importCount,
  newest,
  NOTHING_WAITS,
  shownRows,
  type ImportStatus,
  type Outcome,
  type ShownImport,
  type ShownRow,
} from "../lib/imports.js";
import { PREVIEW_FIELDS } from "../lib/rows.js";

const IMPORTS_SHOWN = 10;

const LABELS: Readonly<Record<Outcome, string>> = {
  created: "created",
  rejected: "refused",
  invalid: "not valid",
  exists: "already in Clockify",
  uncertain: "unknown",
  pending: "waiting",
};
const STATUSES: Readonly<Record<ImportStatus, string>> = {
  previewed: "Press Start to import the rows that wait.",
  importing: "The import runs.",
  completed: "The import is complete.",
  cancelled: "The import is cancelled.",
  failed: "The import stopped before the end. Press Start to continue.",
};
const JOB_STATES = {
  running: "",
  repairing: "A new process takes over the import from a process that stopped.",
  unowned:
    "The import job does not run now. It continues within one hour, or when you press Start.",
} as const;

function day(time: number) {
  return new Date(time).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

/**
 * Start and Cancel for an import that is open. Each button names its import, because another person can preview another
 * file while this page is open. A preview in which no row waits has nothing to start.
 */
function buttons({ importId, status }: ShownImport, nothingWaits = false) {
  if (status === "completed" || status === "cancelled" || nothingWaits)
    return undefined;
  const fields = [hidden({ id: "importId", value: importId })];
  return [
    form({
      id: `start-${importId}`,
      action: "/actions/start",
      fields,
      submit: "Start",
    }),
    form({
      id: `cancel-${importId}`,
      action: "/actions/cancel",
      fields,
      submit: "Cancel",
    }),
  ];
}

const rowsTable = (rows: readonly ShownRow[]) =>
  table({
    caption: "Rows of the newest file",
    rows,
    key: (row) => String(row.rowNumber),
    order: (a, b) => a.rowNumber - b.rowNumber,
    empty: "The file has no rows.",
    columns: [
      { label: "Row", value: (row) => row.rowNumber, rowHeader: true },
      { label: "Outcome", value: (row) => LABELS[row.outcome] },
      { label: "User", value: (row) => row.mapping?.user.name },
      { label: "Project", value: (row) => row.mapping?.project?.name },
      { label: "Task", value: (row) => row.mapping?.task?.name },
      {
        label: "Tags",
        value: (row) => row.mapping?.tags?.map(({ name }) => name).join(", "),
      },
      { label: "Start", value: (row) => row.mapping?.start },
      { label: "End", value: (row) => row.mapping?.end },
      {
        label: "Billable",
        value: ({ mapping }) => mapping && (mapping.billable ? "yes" : "no"),
      },
      { label: "Problem", value: (row) => row.problem },
    ],
  });

const importsTable = (imports: readonly ShownImport[], total: number) =>
  table({
    caption: "Earlier imports",
    rows: imports,
    total,
    key: (item) => item.importId,
    order: (a, b) => b.createdAt - a.createdAt,
    empty: "There are no earlier imports.",
    columns: [
      {
        label: "Previewed",
        value: (item) => day(item.createdAt),
        rowHeader: true,
      },
      { label: "By", value: (item) => item.previewedBy },
      { label: "Status", value: (item) => item.status },
      { label: "Message", value: (item) => item.message },
      { label: "Continue", value: (item) => buttons(item) },
    ],
  });

const handler: ComponentHandler<"components.import"> = async (ctx) => {
  const db = database(ctx.db);
  const installation = { workspaceId: ctx.workspaceId, addonId: ctx.addonId };
  const imports = await newest(db, installation, IMPORTS_SHOWN);
  const latest = imports.at(0);
  const earlier = imports.slice(1);
  const body = [
    html`<p>
      Choose a CSV file and press Preview. Check the rows, then press Start. The
      import runs in the background and continues after a restart.
    </p>`,
    form({
      id: "preview",
      action: "/actions/preview",
      fields: PREVIEW_FIELDS,
      submit: "Preview",
    }),
  ];
  if (latest) {
    const rows = await shownRows(db, {
      ...installation,
      importId: latest.importId,
    });
    const job = await ctx.jobs.status(latest.importId);
    const nothingWaits =
      latest.status === "previewed" &&
      !rows.some(({ outcome }) => outcome === "pending");
    // Directly after Start, the job runs and has not marked the import yet.
    const starts = latest.status === "previewed" && job?.status === "running";
    const progress =
      latest.status === "importing" ? JOB_STATES[job?.status ?? "unowned"] : "";
    body.push(
      html`<h2>Import of ${day(latest.createdAt)}</h2>
        <p>
          Previewed by ${latest.previewedBy}.
          ${starts ? "The import starts." : nothingWaits ? NOTHING_WAITS : STATUSES[latest.status]}
          ${progress}
        </p>
        <p>
          ${Object.entries(LABELS)
            .map(
              ([outcome, label]) =>
                `${rows.filter((row) => row.outcome === outcome).length} ${label}`,
            )
            .join(", ")}.
        </p>
        ${latest.message && html`<p>${latest.message}</p>`}
        ${buttons(latest, nothingWaits)}`,
      rowsTable(rows),
    );
  }
  if (earlier.length)
    body.push(importsTable(earlier, (await importCount(db, installation)) - 1));
  return defineComponent({ ...page("components.import"), body })(ctx);
};
export default handler;
