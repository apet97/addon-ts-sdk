import {
  billableAmount,
  entryMilliseconds,
  round,
  timeEntriesIn,
  workspaceCurrency,
  type TimeWindow,
} from "@apet97/clockify-addon-sdk/define";
import type { Context } from "../generated/context.js";

const QUARTER_HOUR_MS = 15 * 60_000;

/** What an invoice bills for one project. */
export interface Line {
  readonly projectId: string;
  readonly projectName: string;
  readonly hours: number;
  readonly amount: number;
}

export interface Preview {
  readonly currency: string;
  readonly lines: readonly Line[];
  readonly total: number;
}

/** What to bill for these projects: each billable entry that starts in the window, rounded up to the quarter hour. */
export async function invoicePreview(
  clockify: Context["components.preview"]["clockify"],
  projects: readonly { readonly id: string; readonly name: string }[],
  window: TimeWindow,
): Promise<Preview> {
  const names = new Map(projects.map(({ id, name }) => [id, name]));
  const sums = new Map<string, { hours: number; amount: number }>();
  for await (const entry of timeEntriesIn(clockify, window, {
    types: ["REGULAR"],
  })) {
    if (!entry.billable || !names.has(entry.projectId ?? "")) continue;
    // Bill the duration rounded up to the next quarter hour, at the entry's own rate.
    const hours = Math.ceil(entryMilliseconds(entry) / QUARTER_HOUR_MS) / 4;
    const sum = sums.get(entry.projectId!) ?? { hours: 0, amount: 0 };
    sum.hours += hours;
    sum.amount += billableAmount(entry, hours);
    sums.set(entry.projectId!, sum);
  }
  const lines = [...sums].map(([projectId, { hours, amount }]) => ({
    projectId,
    projectName: names.get(projectId)!,
    hours,
    amount: round(amount),
  }));
  return {
    currency: await workspaceCurrency(clockify),
    lines,
    total: round(lines.reduce((sum, line) => sum + line.amount, 0)),
  };
}
