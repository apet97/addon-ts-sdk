import {
  csv,
  httpResponse,
  type HttpResult,
} from "@apet97/clockify-addon-sdk/define";
import {
  METRICS,
  type Cell,
  type DataTable,
  type DimensionName,
} from "./measure.js";

export type Format = "json" | "csv";

/** Bumped when the columns or their meaning change, so a scheduled import can notice. */
const LAYOUT_VERSION = 3;

/** Clockify gives money in hundredths of the currency: 20000 USD is 200.00 USD. The line says so. */
const MONEY_UNIT = "hundredths";

/**
 * One value per line, in both formats. The columns depend only on the feed's grouping, never on the data, so a
 * scheduled refresh does not break when a second currency appears. A multi-currency value is one line per currency.
 * An unknown value is `null` in JSON and empty in CSV, never 0.
 */
function columns(by: readonly DimensionName[]) {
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
    unit: cell.unit === "money" ? MONEY_UNIT : cell.unit,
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

export function serialize(
  table: DataTable,
  format: Format,
  feed: { readonly id: string; readonly name: string },
): HttpResult {
  const header = columns(table.query.by);
  const body = lines(table);
  if (format === "csv")
    return csv(
      header,
      body.map((line) => header.map((name) => line[name])),
    );
  return httpResponse({
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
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
  });
}
