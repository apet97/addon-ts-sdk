import { baseManifest, dayRange, round, seconds, start } from "./lib.js";

start({
  manifest: (base) =>
    baseManifest(base, "bench-billable-amount", [
      "WORKSPACE_READ",
      "USER_READ",
      "TIME_ENTRY_READ",
      "PROJECT_READ",
    ]),
  views: {
    async "GET /api/billable-amount"({ api, query }) {
      const range = dayRange(query.get("start"), query.get("end"));
      if (!range)
        return {
          status: 400,
          json: { message: "Send start and end as YYYY-MM-DD." },
        };
      const workspace = await api.request("GET", "{ws}");
      const currency =
        workspace.currencies?.find((item: any) => item.isDefault)?.code ??
        "USD";
      let cents = 0;
      for (const row of await api.entries(...range))
        if (row.billable && row.hourlyRate?.amount)
          cents += (seconds(row) / 3600) * row.hourlyRate.amount;
      return { json: { currency, amount: round(cents / 100) } };
    },
  },
});
