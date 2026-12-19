import type { Cell, DataTable } from "./measure.js";
import { METRICS, type DimensionName } from "./metrics.js";

export type Format = "json" | "csv";

/** Bumped when the columns or their meaning change, so a scheduled import can notice. */
export const LAYOUT_VERSION = 1;

/**
 * One value per line, in both formats. The columns depend only on the feed's grouping, never on the data, so a
 * scheduled refresh does not break when a second currency appears. A multi-currency value is one line per currency.
 * An unknown value is `null` in JSON and empty in CSV, never 0.
 */
export function columns(by: readonly DimensionName[]) {
  return [
    "level",
    ...by.flatMap((name) => [name, `${name}_name`]),
    "metric",
    "unit",
    "currency",
    "value",
    "status",
    "reasons",
  ];
}

type Line = Readonly<Record<string, string | number | null>>;

function lines(table: DataTable): Line[] {
  const { by } = table.query;
  const line = (
    level: "row" | "total",
    cell: Cell,
    key: Partial<Record<DimensionName, string | null>> = {},
    names: Partial<Record<DimensionName, string | null>> = {},
  ): Line => ({
    level,
    ...Object.fromEntries(
      by.flatMap((name) => [
        [name, key[name] ?? null],
        [`${name}_name`, names[name] ?? null],
      ]),
    ),
    metric: cell.metric,
    unit: cell.unit,
    currency: cell.currency,
    value: cell.status === "known" ? cell.value : null,
    status: cell.status,
    reasons: cell.reasons.join(" "),
  });
  return [
    ...table.rows.flatMap((row) =>
      row.cells.map((cell) => line("row", cell, row.key, row.names)),
    ),
    ...table.totals.map((cell) => line("total", cell)),
  ];
}

/** Text cells that a spreadsheet would run as a formula get a leading apostrophe. Numbers are left alone. */
function csvCell(value: string | number | null) {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function serialize(
  table: DataTable,
  format: Format,
  feed: { readonly id: string; readonly name: string },
): { readonly contentType: string; readonly body: string } {
  const header = columns(table.query.by);
  const body = lines(table);
  if (format === "csv")
    return {
      contentType: "text/csv; charset=utf-8",
      body:
        [
          header,
          ...body.map((line) => header.map((name) => line[name] ?? null)),
        ]
          .map((cells) => cells.map(csvCell).join(","))
          .join("\r\n") + "\r\n",
    };
  return {
    contentType: "application/json; charset=utf-8",
    body: JSON.stringify({
      feed,
      layout: LAYOUT_VERSION,
      query: table.query,
      metrics: Object.fromEntries(
        table.query.metrics.map((name) => [name, METRICS[name]]),
      ),
      columns: header,
      lines: body,
    }),
  };
}
