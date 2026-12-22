import {
  Api,
  baseManifest,
  installations,
  round,
  seconds,
  start,
} from "./lib.js";

const DAY = 86_400_000;

/** Seconds of finished entries that start in [from, until), for each user who has any. */
async function totals(api: Api, from: number, until: number) {
  const sums = new Map<string, number>();
  for (const user of await api.all("{ws}/users"))
    for (const row of await api.userEntries(user.id, from, until))
      if (row.timeInterval.end)
        sums.set(user.id, (sums.get(user.id) ?? 0) + seconds(row));
  return sums;
}

start({
  manifest: (base) =>
    baseManifest(base, "bench-payroll-week", [
      "WORKSPACE_READ",
      "USER_READ",
      "TIME_ENTRY_READ",
    ]),
  views: {
    async "GET /api/payroll"({ claims, query }) {
      const weekStart = query.get("weekStart");
      if (!weekStart || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart))
        return {
          status: 400,
          json: { message: "Send weekStart as YYYY-MM-DD." },
        };
      const installation = installations.get(claims.workspaceId);
      if (!installation)
        return {
          status: 409,
          json: { message: "The add-on is not installed." },
        };
      const api = new Api(
        installation.apiUrl,
        installation.token,
        claims.workspaceId,
      );
      const from = Date.parse(`${weekStart}T00:00:00Z`);
      const users = [...(await totals(api, from, from + 7 * DAY))]
        .map(([userId, total]) => ({ userId, hours: round(total / 3600) }))
        .sort((a, b) => (a.userId < b.userId ? -1 : 1));
      return { json: { weekStart, users } };
    },
  },
});
