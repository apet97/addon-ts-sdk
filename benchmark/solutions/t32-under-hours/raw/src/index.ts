import {
  Api,
  baseManifest,
  installations,
  round,
  seconds,
  settings,
  start,
} from "./lib.js";

const DAY = 86_400_000;

/** Seconds of finished entries that start in [from, until), for every workspace user. */
async function totals(api: Api, from: number, until: number) {
  const sums = new Map<string, number>();
  for (const user of await api.all("{ws}/users")) {
    let total = 0;
    for (const row of await api.userEntries(user.id, from, until))
      if (row.timeInterval.end) total += seconds(row);
    sums.set(user.id, total);
  }
  return sums;
}

start({
  manifest: (base) =>
    baseManifest(
      base,
      "bench-under-hours",
      ["WORKSPACE_READ", "USER_READ", "TIME_ENTRY_READ"],
      {
        settings: {
          tabs: [
            {
              id: "general",
              name: "General",
              settings: [
                {
                  id: "minimumHours",
                  name: "Minimum hours a week",
                  type: "NUMBER",
                  value: 30,
                  accessLevel: "ADMINS",
                },
              ],
            },
          ],
        },
      },
    ),
  views: {
    async "GET /api/under-hours"({ claims, query }) {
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
      const minimumHours = Number(
        settings.get(claims.workspaceId)?.minimumHours ?? 30,
      );
      const from = Date.parse(`${weekStart}T00:00:00Z`);
      const users = [...(await totals(api, from, from + 7 * DAY))]
        .filter(([, total]) => total / 3600 < minimumHours)
        .sort(([, a], [, b]) => a - b)
        .map(([userId, total]) => ({
          userId,
          hours: round(total / 3600),
          missingHours: round(minimumHours - total / 3600),
        }));
      return { json: { weekStart, minimumHours, users } };
    },
  },
});
