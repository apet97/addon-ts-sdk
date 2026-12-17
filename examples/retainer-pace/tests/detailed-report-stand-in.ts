import { startOfDayIn } from "@apet97/clockify115-sdk/dates";
import type { AddonEmulator } from "@apet97/clockify115-testkit/addon";

type Row = Readonly<Record<string, unknown>>;
type Interval = { start: string; end: string | null };
type Filter = { ids?: readonly string[] } | undefined;
type Body = {
  dateRangeStart: string;
  dateRangeEnd: string;
  timeZone: string;
  amountShown?: string;
  projects?: Filter;
  clients?: Filter;
  detailedFilter: { page: number; pageSize: number };
};

const CURRENCY = "USD";

/**
 * Test-only stand-in for the detailed report, which the emulator does not answer yet. It answers
 * POST {reportsUrl}/workspaces/{workspaceId}/reports/detailed from the emulator state, and passes every
 * other request to the emulator. Delete it when the emulator answers that request.
 * `amountsForbidden` answers 403 to a report with amounts, as Clockify does for a role that cannot see rates.
 */
export function detailedReportStandIn(
  clock: AddonEmulator,
  options: { readonly amountsForbidden?: boolean } = {},
): typeof fetch {
  const route = `${clock.reportsUrl}/workspaces/${clock.workspaceId}/reports/detailed`;
  return async (input, init) => {
    const request = new Request(input, init);
    if (request.method !== "POST" || request.url !== route)
      return clock.fetch(request);
    const body = (await request.json()) as Body;
    const hidden = body.amountShown === "HIDE_AMOUNT";
    if (options.amountsForbidden && !hidden)
      return Response.json(
        { code: 403, message: "Forbidden" },
        { status: 403 },
      );
    const next = new Date(
      Date.parse(body.dateRangeEnd.slice(0, 10)) + 86_400_000,
    );
    const from = Date.parse(
      startOfDayIn(body.dateRangeStart.slice(0, 10), body.timeZone),
    );
    const to = Date.parse(
      startOfDayIn(next.toISOString().slice(0, 10), body.timeZone),
    );
    const state = clock.state as unknown as Record<string, readonly Row[]>;
    const clientOf = new Map(
      state.projects.map((project) => [project.id, project.clientId]),
    );
    const rows = state.entries
      .filter((entry) => {
        const { start, end } = entry.timeInterval as Interval;
        const at = Date.parse(start);
        return (
          end !== null &&
          at >= from &&
          at < to &&
          (!body.projects?.ids ||
            body.projects.ids.includes(entry.projectId as string)) &&
          (!body.clients?.ids ||
            body.clients.ids.includes(clientOf.get(entry.projectId) as string))
        );
      })
      .map((entry) => {
        const { start, end } = entry.timeInterval as Interval & { end: string };
        const duration = (Date.parse(end) - Date.parse(start)) / 1000;
        const rate =
          (entry.hourlyRate as { amount?: number } | null)?.amount ?? 0;
        return {
          _id: entry.id,
          id: entry.id,
          projectId: entry.projectId,
          clientId: clientOf.get(entry.projectId) ?? "",
          billable: entry.billable === true,
          timeInterval: { start, end, duration },
          currency: CURRENCY,
          amount: entry.billable === true ? (rate * duration) / 3600 : 0,
        };
      })
      .sort(
        (a, b) =>
          Date.parse(b.timeInterval.start) - Date.parse(a.timeInterval.start),
      );
    const amount = rows.reduce((sum, row) => sum + row.amount, 0);
    const { page, pageSize } = body.detailedFilter;
    return Response.json({
      totals: [
        {
          _id: "",
          totalTime: rows.reduce(
            (sum, row) => sum + row.timeInterval.duration,
            0,
          ),
          entriesCount: rows.length,
          numOfCurrencies: 1,
          ...(!hidden && {
            totalAmount: amount,
            totalAmountByCurrency: [{ currency: CURRENCY, amount }],
            amounts: [
              {
                type: "EARNED",
                value: amount,
                amountByCurrency: [{ currency: CURRENCY, amount }],
              },
            ],
          }),
        },
      ],
      timeentries: rows
        .slice((page - 1) * pageSize, page * pageSize)
        .map(({ amount: rowAmount, ...row }) =>
          hidden ? row : { ...row, amount: rowAmount },
        ),
    });
  };
}
