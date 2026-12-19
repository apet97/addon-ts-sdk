import {
  Api,
  baseManifest,
  installations,
  round,
  seconds,
  settings,
  start,
} from "./lib.js";

const results = new Map<string, unknown>();

async function check(workspaceId: string, weekStart: string) {
  const installation = installations.get(workspaceId);
  if (!installation) return;
  const api = new Api(installation.apiUrl, installation.token, workspaceId);
  const limit = Number(settings.get(workspaceId)?.weeklyLimitHours ?? 40);
  const from = Date.parse(`${weekStart}T00:00:00Z`);
  const totals = new Map<string, number>();
  for (const row of await api.entries(from, from + 7 * 86_400_000))
    totals.set(row.userId, (totals.get(row.userId) ?? 0) + seconds(row));
  const users = [...totals]
    .map(([userId, total]) => ({
      userId,
      hours: round(total / 3600),
      overtimeHours: round(total / 3600 - limit),
    }))
    .filter((row) => row.overtimeHours > 0)
    .sort((a, b) => b.overtimeHours - a.overtimeHours);
  results.set(`${workspaceId}/${weekStart}`, { weekStart, users });
}

start({
  manifest: (base) =>
    baseManifest(
      base,
      "bench-overtime-job",
      ["WORKSPACE_READ", "USER_READ", "TIME_ENTRY_READ", "PROJECT_READ"],
      {
        settings: {
          tabs: [
            {
              id: "general",
              name: "General",
              settings: [
                {
                  id: "weeklyLimitHours",
                  name: "Weekly limit (hours)",
                  type: "NUMBER",
                  value: 40,
                  accessLevel: "ADMINS",
                },
              ],
            },
          ],
        },
      },
    ),
  views: {
    "POST /api/overtime/run"({ claims, body }) {
      const weekStart = (body as { weekStart?: string } | undefined)?.weekStart;
      if (!weekStart || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart))
        return {
          status: 400,
          json: { message: "Send weekStart as YYYY-MM-DD." },
        };
      results.delete(`${claims.workspaceId}/${weekStart}`);
      setImmediate(() =>
        check(claims.workspaceId, weekStart).catch((error) =>
          console.error(error),
        ),
      );
      return { status: 202, json: { status: "started" } };
    },
    "GET /api/overtime"({ claims, query }) {
      const result = results.get(
        `${claims.workspaceId}/${query.get("weekStart")}`,
      );
      return result
        ? { json: result }
        : { status: 404, json: { message: "No finished run for that week." } };
    },
  },
});
