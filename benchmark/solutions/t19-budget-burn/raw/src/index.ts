import { baseManifest, round, seconds, start } from "./lib.js";

start({
  manifest: (base) =>
    baseManifest(base, "bench-budget-burn", [
      "WORKSPACE_READ",
      "USER_READ",
      "TIME_ENTRY_READ",
      "PROJECT_READ",
    ]),
  views: {
    async "GET /api/budget"({ api, query }) {
      const projectId = query.get("projectId");
      const budget = Number(query.get("budget"));
      if (!projectId || !Number.isFinite(budget) || budget <= 0)
        return {
          status: 400,
          json: { message: "Send projectId and a positive budget." },
        };
      // Look the project up in the list: a single-project read is not always answered.
      const projects = await api.all("{ws}/projects?archived=false");
      const archived = await api
        .all("{ws}/projects?archived=true")
        .catch(() => []);
      if (
        ![...projects, ...archived].some((item: any) => item.id === projectId)
      )
        return { status: 404, json: { message: "No such project." } };
      const workspace = await api.request("GET", "{ws}");
      const currency =
        workspace.currencies?.find((item: any) => item.isDefault)?.code ??
        "USD";
      let cents = 0;
      for (const user of await api.all("{ws}/users"))
        for (const row of await api.all(`{ws}/user/${user.id}/time-entries`))
          if (
            row.projectId === projectId &&
            row.billable &&
            row.timeInterval?.end &&
            row.hourlyRate?.amount
          )
            cents += (seconds(row) / 3600) * row.hourlyRate.amount;
      const spent = round(cents / 100);
      return {
        json: {
          currency,
          spent,
          remaining: round(Math.max(0, budget - spent)),
          percentUsed: round((spent / budget) * 100, 1),
          overBudget: spent > budget,
        },
      };
    },
  },
});
