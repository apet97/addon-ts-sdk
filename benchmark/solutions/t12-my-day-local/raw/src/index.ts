import { baseManifest, seconds, start } from "./lib.js";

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
    baseManifest(base, "bench-my-day-local", [
      "WORKSPACE_READ",
      "USER_READ",
      "TIME_ENTRY_READ",
    ]),
  views: {
    async "GET /api/my-day"({ api, claims, query }) {
      const date = query.get("date");
      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date))
        return { status: 400, json: { message: "Send date as YYYY-MM-DD." } };
      // Only the viewer's Clockify profile names their time zone. No token does.
      const users = await api.all("{ws}/users");
      const me = users.find((user) => user.id === claims.user);
      const timeZone = me?.settings?.timeZone ?? "UTC";
      const next = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000)
        .toISOString()
        .slice(0, 10);
      const from = midnight(date, timeZone);
      const until = midnight(next, timeZone);
      // Clockify reads the list bounds as wall-clock times in the caller's time zone, so the day's own instants
      // would shift the rows by that zone's offset. Ask for a day more on each side and keep the entries whose
      // start instant falls in the day.
      const DAY = 86_400_000;
      const range = `start=${new Date(from - DAY).toISOString()}&end=${new Date(until + DAY).toISOString()}`;
      let total = 0;
      let count = 0;
      for (const row of await api.userEntries(String(claims.user), range)) {
        const begin = Date.parse(row.timeInterval.start);
        if (row.timeInterval.end && begin >= from && begin < until) {
          total += seconds(row);
          count++;
        }
      }
      return { json: { date, seconds: total, entries: count } };
    },
  },
});
