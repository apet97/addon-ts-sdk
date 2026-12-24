import { parseCsv } from "@apet97/clockify-addon-sdk/define";
import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import {
  existingEntries,
  failureText,
  readDirectory,
} from "../lib/clockify.js";
import {
  database,
  NOTHING_WAITS,
  storePreview,
  type StoredRow,
} from "../lib/imports.js";
import {
  MAX_ROWS,
  PREVIEW_FIELDS,
  readHeader,
  readRow,
  type Directory,
  type ReadRow,
} from "../lib/rows.js";

function refuse(message: string): never {
  throw new FormError({ csv: message });
}

const handler: ActionHandler<"actions.preview"> = async (ctx) => {
  const db = database(ctx.db);
  const parsed = parseCsv(parseForm(PREVIEW_FIELDS, ctx.body).csv);
  if (!parsed.ok)
    refuse(`Row ${parsed.openRow} has a quote that does not close.`);
  const [header = [], ...records] = parsed.records;
  const data = records
    .map((cells, index) => ({ row: index + 2, cells }))
    .filter(({ cells }) => cells.some((cell) => cell.trim()));
  if (!data.length) refuse("The file has no rows.");
  const columns = readHeader(header);
  if (typeof columns === "string") refuse(columns);
  if (data.length > MAX_ROWS)
    refuse(
      `The file has more than ${MAX_ROWS} rows. Split it into smaller files.`,
    );
  const read: ReadRow[] = [];
  let directory: Directory;
  let existing: Awaited<ReturnType<typeof existingEntries>>;
  try {
    directory = await readDirectory(ctx.clockify);
    const seen = new Map<string, number>();
    for (const { row, cells } of data)
      read.push(await readRow(row, cells, columns, directory, seen));
    existing = await existingEntries(
      ctx.clockify.timeEntries,
      read.flatMap((row) => (row.outcome === "invalid" ? [] : [row.entry])),
    );
  } catch (error) {
    const message = await failureText(error);
    if (message === undefined) throw error;
    return { status: "failed", message };
  }
  const rows = read.map((row): StoredRow => {
    if (row.outcome === "invalid") return row;
    const found = existing(row.entry);
    if (found?.outcome === "invalid") return { row: row.row, ...found };
    return found ? { ...row, ...found } : row;
  });
  const importId = crypto.randomUUID();
  const person = directory.users.find(({ id }) => id === ctx.userId);
  await db.atomic(
    storePreview(
      { workspaceId: ctx.workspaceId, addonId: ctx.addonId, importId },
      { createdAt: ctx.now(), previewedBy: person?.name ?? "An admin" },
      rows,
    ),
  );
  const count = (outcome: StoredRow["outcome"]) =>
    rows.filter((row) => row.outcome === outcome).length;
  return {
    status: "previewed",
    importId,
    message: `${count("pending")} rows can be imported, ${count("invalid")} rows are not valid and ${count("exists")} rows are already in Clockify. ${count("pending") ? "Check the rows on this page, then press Start." : NOTHING_WAITS}`,
    rows: rows.map((row) =>
      row.outcome === "invalid"
        ? row
        : { row: row.row, outcome: row.outcome, ...row.mapping },
    ),
  };
};
export default handler;
