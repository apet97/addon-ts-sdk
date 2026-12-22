// Overlap finder: lists pairs of one person's time entries that cover the same time.
// Raw Clockify API, Node standard library only.
import {
  all,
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

const KEY = "overlap-finder";
const manifest = {
  schemaVersion: "1.3",
  key: KEY,
  name: "Overlap finder",
  baseUrl: baseUrl(),
  minimalSubscriptionPlan: "ALL",
  scopes: ["TIME_ENTRY_READ", "USER_READ"],
  lifecycle: [
    { type: "INSTALLED", path: "/lifecycle/installed" },
    { type: "DELETED", path: "/lifecycle/deleted" },
  ],
  webhooks: [],
  components: [
    { type: "sidebar", accessLevel: "EVERYONE", path: "/", label: "Overlaps" },
  ],
};

const store = load<{ installs: Record<string, Install> }>({ installs: {} });

const page = `<!doctype html><meta charset="utf-8"><title>Overlaps</title>
<form id="f"><input type="date" name="from"> <input type="date" name="to"> <button>Find</button></form><pre id="out"></pre>
<script>
const token = new URLSearchParams(location.search).get("auth_token");
document.getElementById("f").onsubmit = async (e) => {
  e.preventDefault();
  const q = new URLSearchParams(new FormData(e.target));
  const r = await fetch("api/overlaps?" + q, { headers: { "x-addon-token": token } });
  document.getElementById("out").textContent = JSON.stringify(await r.json(), null, 2);
};
</script>`;

type Entry = {
  id: string;
  userId: string;
  timeInterval: { start: string; end: string | null };
};

function overlapsOf(entries: Entry[]) {
  const rows = entries
    .filter((e) => e.timeInterval?.start && e.timeInterval?.end)
    .map((e) => ({
      id: e.id,
      userId: e.userId,
      start: Date.parse(e.timeInterval.start),
      end: Date.parse(e.timeInterval.end!),
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const result: {
    userId: string;
    entryIds: [string, string];
    minutes: number;
  }[] = [];
  for (let i = 0; i < rows.length; i++)
    for (let j = i + 1; j < rows.length && rows[j].start < rows[i].end; j++) {
      const shared = Math.min(rows[i].end, rows[j].end) - rows[j].start;
      if (shared > 0)
        result.push({
          userId: rows[i].userId,
          entryIds: [rows[i].id, rows[j].id],
          minutes: Math.floor(shared / 60000),
        });
    }
  return result;
}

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
  if (req.method === "GET" && url.pathname === "/api/overlaps") {
    const claims = verifyToken(req.headers["x-addon-token"] as string, KEY);
    const install = claims && store.installs[claims.workspaceId];
    if (!claims || !install) return send(res, 401, { error: "unauthorized" });
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    if (!isDay(from) || !isDay(to) || from > to)
      return send(res, 400, {
        error: "from and to must be YYYY-MM-DD, from <= to",
      });
    // Only the viewer's Clockify profile names their time zone. No token does.
    const users = await all(install, "{ws}/users");
    const viewer = users.find((user) => user.id === claims.user);
    const zone = viewer?.settings?.timeZone || "UTC";
    const lower = startOfDay(from, zone);
    const next = new Date(Date.parse(to + "T00:00:00Z") + 86_400_000)
      .toISOString()
      .slice(0, 10);
    const upper = startOfDay(next, zone);
    const people = isAdmin(claims)
      ? users.map((u) => u.id as string)
      : [claims.user as string];
    const overlaps = [];
    for (const userId of people) {
      const entries: Entry[] = await all(
        install,
        `{ws}/user/${userId}/time-entries`,
      );
      const inRange = entries.filter((e) => {
        const start = Date.parse(e.timeInterval?.start ?? "");
        return start >= lower && start < upper;
      });
      overlaps.push(...overlapsOf(inRange));
    }
    return send(res, 200, { overlaps });
  }
  send(res, 404, { error: "not found" });
});
