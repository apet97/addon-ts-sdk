import { baseManifest, round, seconds, start } from "./lib.js";

const DAYS = [
  "SUNDAY",
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
];

/** The UTC instant of local midnight on a calendar day in a time zone. */
function midnight(day: string, timeZone: string) {
  const guess = Date.parse(`${day}T00:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(guess));
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  const local = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return guess - (local - guess);
}

start({
  manifest: (base) =>
    baseManifest(base, "bench-week-total", [
      "WORKSPACE_READ",
      "USER_READ",
      "TIME_ENTRY_READ",
      "PROJECT_READ",
    ]),
  views: {
    async "GET /api/week-total"({ api, claims, query }) {
      const date = query.get("date");
      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date))
        return { status: 400, json: { message: "Send date as YYYY-MM-DD." } };
      const users = await api.all("{ws}/users");
      const me = users.find((user: any) => user.id === claims.user);
      const timeZone = claims.timezone ?? me?.settings?.timeZone ?? "UTC";
      const first = DAYS.indexOf(me?.settings?.weekStart ?? "MONDAY");
      const day = new Date(`${date}T00:00:00Z`);
      const back = (day.getUTCDay() - first + 7) % 7;
      const weekStart = new Date(day.getTime() - back * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const weekEnd = new Date(
        Date.parse(`${weekStart}T00:00:00Z`) + 7 * 86_400_000,
      )
        .toISOString()
        .slice(0, 10);
      const from = midnight(weekStart, timeZone);
      const until = midnight(weekEnd, timeZone);
      // Clockify reads a user's list bounds as wall-clock times in that user's zone, so the week's own instants
      // would shift the rows by the zone's offset. Widen by a day each side (more than any offset) and keep the
      // entries whose start instant falls in the week.
      const range = `start=${new Date(from - 86_400_000).toISOString()}&end=${new Date(until + 86_400_000).toISOString()}`;
      let total = 0;
      for (const row of await api.userEntries(String(claims.user), range)) {
        const begin = Date.parse(row.timeInterval.start);
        if (row.timeInterval.end && begin >= from && begin < until)
          total += seconds(row);
      }
      return { json: { weekStart, hours: round(total / 3600) } };
    },
  },
});
