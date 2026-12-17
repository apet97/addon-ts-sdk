import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";
import {
  entriesIn,
  failureText,
  listedKey,
  readDirectory,
} from "../lib/clockify.js";
import { parseCsv } from "../lib/csv.js";
import { database, storePreview, type StoredRow } from "../lib/imports.js";
import {
  entryKey,
  MAX_ROWS,
  PREVIEW_FIELDS,
  readHeader,
  readRow,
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
  const existing = new Map<string, string>();
  try {
    const directory = await readDirectory(ctx.clockify);
    const seen = new Map<string, number>();
    for (const { row, cells } of data)
      read.push(await readRow(row, cells, columns, directory, seen));
    const spans = new Map<string, { first: number; last: number }>();
    for (const row of read) {
      if (row.outcome === "invalid") continue;
      const start = Date.parse(row.entry.start);
      const span = spans.get(row.entry.userId) ?? { first: start, last: start };
      spans.set(row.entry.userId, {
        first: Math.min(span.first, start),
        last: Math.max(span.last, start),
      });
    }
    for (const [userId, { first, last }] of spans)
      for await (const entry of entriesIn(
        (request) => ctx.clockify.timeEntries.listForUser(request),
        userId,
        {
          start: new Date(first).toISOString(),
          end: new Date(last + 1_000).toISOString(),
        },
      ))
        existing.set(listedKey(userId, entry), entry.id);
  } catch (error) {
    const message = await failureText(error);
    if (message === undefined) throw error;
    return { status: "failed", message };
  }
  const rows = read.map((row): StoredRow => {
    if (row.outcome === "invalid") return row;
    const entryId = existing.get(entryKey(row.entry));
    return entryId
      ? { ...row, outcome: "exists", entryId }
      : { ...row, outcome: "pending" };
  });
  const importId = crypto.randomUUID();
  await db.atomic(
    storePreview(
      { workspaceId: ctx.workspaceId, addonId: ctx.addonId, importId },
      Date.now(),
      rows,
    ),
  );
  const count = (outcome: StoredRow["outcome"]) =>
    rows.filter((row) => row.outcome === outcome).length;
  return {
    status: "previewed",
    importId,
    message: `${count("pending")} rows can be imported, ${count("invalid")} rows are not valid and ${count("exists")} rows are already in Clockify. Open the page again to see each row, then press Start.`,
    rows: rows.map((row) =>
      row.outcome === "invalid"
        ? row
        : { row: row.row, outcome: row.outcome, ...row.mapping },
    ),
  };
};
export default handler;
