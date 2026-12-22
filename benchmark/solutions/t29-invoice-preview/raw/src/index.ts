// Invoice preview: per project of a client, billable time rounded up to quarter hours per entry,
// priced at each entry's rate. Raw Clockify API, Node standard library only.
import {
  all,
  api,
  baseUrl,
  type Install,
  isAdmin,
  isDay,
  load,
  readJson,
  save,
  send,
  serve,
  startOfDay,
  verifyToken,
} from "./lib.js";

const KEY = "invoice-preview";
const manifest = {
  schemaVersion: "1.3",
  key: KEY,
  name: "Invoice preview",
  baseUrl: baseUrl(),
  minimalSubscriptionPlan: "ALL",
  scopes: [
    "TIME_ENTRY_READ",
    "USER_READ",
    "PROJECT_READ",
    "CLIENT_READ",
    "WORKSPACE_READ",
  ],
  lifecycle: [
    { type: "INSTALLED", path: "/lifecycle/installed" },
    { type: "DELETED", path: "/lifecycle/deleted" },
  ],
  webhooks: [],
  components: [
    {
      type: "sidebar",
      accessLevel: "ADMINS",
      path: "/",
      label: "Invoice preview",
    },
  ],
};

const store = load<{ installs: Record<string, Install> }>({ installs: {} });

const page = `<!doctype html><meta charset="utf-8"><title>Invoice preview</title>
<form id="f">Client ID <input name="clientId"> From <input type="date" name="from"> to <input type="date" name="to"> <button>Preview</button></form>
<table id="t"></table>
<script>
const token = new URLSearchParams(location.search).get("auth_token");
document.getElementById("f").onsubmit = async (e) => {
  e.preventDefault();
  const r = await fetch("api/invoice-preview?" + new URLSearchParams(new FormData(e.target)), { headers: { "x-addon-token": token } });
  const data = await r.json();
  const t = document.getElementById("t");
  t.innerHTML = "";
  for (const l of data.lines ?? []) t.insertRow().innerHTML = "<td>" + l.projectName + "</td><td>" + l.hours + " h</td><td>" + l.amount.toFixed(2) + " " + data.currency + "</td>";
  t.insertRow().innerHTML = "<td>Total</td><td></td><td>" + (data.total ?? 0).toFixed(2) + " " + data.currency + "</td>";
};
</script>`;

const QUARTER = 15 * 60_000;

serve(async (req, res, url) => {
  if (req.method === "GET" && url.pathname === "/manifest")
    return send(res, 200, manifest);
  if (req.method === "GET" && url.pathname === "/")
    return send(res, 200, page, "text/html; charset=utf-8");
  if (req.method === "POST" && url.pathname.startsWith("/lifecycle/")) {
    const claims = verifyToken(
      req.headers["x-addon-lifecycle-token"] as string,
      KEY,
    );
    const body = await readJson(req);
    if (!claims) return send(res, 401, { error: "invalid lifecycle token" });
    const workspaceId = body.workspaceId ?? claims.workspaceId;
    if (url.pathname === "/lifecycle/installed")
      store.installs[workspaceId] = {
        workspaceId,
        authToken: body.authToken,
        apiUrl: body.apiUrl,
        webhookTokens: [],
      };
    else if (url.pathname === "/lifecycle/deleted")
      delete store.installs[workspaceId];
    save(store);
    return send(res, 200, {});
  }
  if (req.method === "GET" && url.pathname === "/api/invoice-preview") {
    const claims = verifyToken(req.headers["x-addon-token"] as string, KEY);
    const install = claims && store.installs[claims.workspaceId];
    if (!claims || !install) return send(res, 401, { error: "unauthorized" });
    if (!isAdmin(claims))
      return send(res, 403, { error: "owners and admins only" });
    const clientId = url.searchParams.get("clientId");
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    if (!clientId || !isDay(from) || !isDay(to) || from > to)
      return send(res, 400, { error: "send clientId, from and to" });
    // Only the viewer's Clockify profile names their time zone. No token does.
    const users = await all(install, "{ws}/users");
    const viewer = users.find((user) => user.id === claims.user);
    const zone = viewer?.settings?.timeZone || "UTC";
    const lower = startOfDay(from, zone);
    const next = new Date(Date.parse(to + "T00:00:00Z") + 86_400_000)
      .toISOString()
      .slice(0, 10);
    const upper = startOfDay(next, zone);

    const workspace = (await api(install, "GET", "{ws}")).body;
    const projects = (await all(install, "{ws}/projects")).filter(
      (p) => p.clientId === clientId,
    );
    const names = new Map(
      projects.map((p) => [p.id as string, p.name as string]),
    );
    const lines = new Map<string, { minutes: number; cents: number }>();
    let currency: string | undefined =
      workspace?.currencyCode ?? workspace?.hourlyRate?.currency;
    for (const user of users) {
      for (const entry of await all(
        install,
        `{ws}/user/${user.id}/time-entries`,
      )) {
        if (
          !entry.billable ||
          !names.has(entry.projectId) ||
          !entry.timeInterval?.end
        )
          continue;
        const start = Date.parse(entry.timeInterval.start);
        if (!(start >= lower && start < upper)) continue;
        const billed =
          Math.ceil((Date.parse(entry.timeInterval.end) - start) / QUARTER) *
          15; // minutes
        const rate = entry.hourlyRate?.amount ?? 0; // cents per hour
        currency ??= entry.hourlyRate?.currency;
        const line = lines.get(entry.projectId) ?? { minutes: 0, cents: 0 };
        line.minutes += billed;
        line.cents += (rate * billed) / 60;
        lines.set(entry.projectId, line);
      }
    }
    const result = [...lines]
      .filter(([, line]) => line.minutes > 0)
      .map(([projectId, line]) => ({
        projectId,
        projectName: names.get(projectId),
        hours: line.minutes / 60,
        amount: Math.round(line.cents) / 100,
      }))
      .sort((a, b) =>
        String(a.projectName).localeCompare(String(b.projectName)),
      );
    const total =
      Math.round(result.reduce((sum, line) => sum + line.amount * 100, 0)) /
      100;
    return send(res, 200, { currency, lines: result, total });
  }
  send(res, 404, { error: "not found" });
});
