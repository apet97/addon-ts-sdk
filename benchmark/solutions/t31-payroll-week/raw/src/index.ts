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
  // Clockify reads the list bounds as wall-clock times in the caller's time zone (here the user who installed
  // the add-on), so the week's own instants would shift the rows by that zone's offset. Ask for a day more on
  // each side (more than any offset) and keep the entries whose start instant falls in the week.
  const range = `start=${new Date(from - DAY).toISOString()}&end=${new Date(until + DAY).toISOString()}`;
  const sums = new Map<string, number>();
  for (const user of await api.all("{ws}/users"))
    for (const row of await api.userEntries(user.id, range)) {
      const begin = Date.parse(row.timeInterval.start);
      if (row.timeInterval.end && begin >= from && begin < until)
        sums.set(user.id, (sums.get(user.id) ?? 0) + seconds(row));
    }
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
