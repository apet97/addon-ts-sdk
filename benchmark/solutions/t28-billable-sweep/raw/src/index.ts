// Billable sweep: an admin job that makes the chosen people's entries in a date range billable,
// except #internal work. Raw Clockify API, Node standard library only.
import { randomUUID } from "node:crypto";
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
  writeOnce,
} from "./lib.js";

const KEY = "billable-sweep";
const manifest = {
  schemaVersion: "1.3",
  key: KEY,
  name: "Billable sweep",
  baseUrl: baseUrl(),
  minimalSubscriptionPlan: "ALL",
  scopes: ["TIME_ENTRY_READ", "TIME_ENTRY_WRITE", "USER_READ"],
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
      label: "Billable sweep",
    },
  ],
};

const store = load<{ installs: Record<string, Install> }>({ installs: {} });
const jobs = new Map<
  string,
  {
    workspaceId: string;
    status: "running" | "done" | "failed";
    changed: number;
    error?: string;
  }
>();

const page = `<!doctype html><meta charset="utf-8"><title>Billable sweep</title>
<form id="f">From <input type="date" name="from"> to <input type="date" name="to"> People (IDs, comma separated) <input name="users"> <button>Run</button></form><pre id="out"></pre>
<script>
const token = new URLSearchParams(location.search).get("auth_token");
const headers = { "x-addon-token": token, "content-type": "application/json" };
document.getElementById("f").onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const body = { from: f.get("from"), to: f.get("to"), userIds: String(f.get("users")).split(",").map((s) => s.trim()).filter(Boolean) };
  const { jobId } = await (await fetch("api/billable-sweep", { method: "POST", headers, body: JSON.stringify(body) })).json();
  for (;;) {
    const job = await (await fetch("api/billable-sweep/" + jobId, { headers })).json();
    document.getElementById("out").textContent = JSON.stringify(job);
    if (job.status !== "running") break;
    await new Promise((r) => setTimeout(r, 1000));
  }
};
</script>`;

const PASSES = 5;
const wanted = (entry: any) => !/#internal/i.test(entry.description ?? "");

/**
 * A write answered 429 or 5xx may have been applied, so it is never resent as such. Each pass reads
 * the entries again and writes only what is still wrong; setting the flag again is harmless. A write
 * sends all fields of an entry, so each entry is read again directly before it: a person can edit or
 * move it while the sweep writes others.
 */
async function sweep(
  install: Install,
  jobId: string,
  userIds: string[],
  lower: number,
  upper: number,
) {
  const job = jobs.get(jobId)!;
  const due = (entry: any) => {
    const start = Date.parse(entry.timeInterval?.start ?? "");
    const inRange = start >= lower && start < upper && entry.timeInterval.end;
    return inRange && entry.billable !== wanted(entry);
  };
  const wrong = async () => {
    const found = [];
    for (const userId of userIds)
      for (const entry of await all(install, `{ws}/user/${userId}/time-entries`))
        if (due(entry)) found.push(entry);
    return found;
  };
  try {
    const todo = await wrong();
    let left = todo;
    for (let pass = 1; left.length && pass <= PASSES; pass++) {
      for (const { id } of left) {
        const entry = (await api(install, "GET", `{ws}/time-entries/${id}`)).body;
        if (!due(entry)) continue;
        await writeOnce(() =>
          api(install, "PUT", `{ws}/time-entries/${entry.id}`, {
            start: entry.timeInterval.start,
            end: entry.timeInterval.end,
            billable: wanted(entry),
            description: entry.description ?? "",
            projectId: entry.projectId ?? undefined,
            taskId: entry.taskId ?? undefined,
            tagIds: entry.tagIds ?? undefined,
            type: entry.type ?? undefined,
          }),
        );
      }
      left = await wrong();
    }
    job.changed = todo.length - left.length;
    if (left.length) throw new Error(`${left.length} entries are still not right.`);
    job.status = "done";
  } catch (error) {
    job.status = "failed";
    job.error = String(error);
  }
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
  if (
    url.pathname === "/api/billable-sweep" ||
    url.pathname.startsWith("/api/billable-sweep/")
  ) {
    const claims = verifyToken(req.headers["x-addon-token"] as string, KEY);
    const install = claims && store.installs[claims.workspaceId];
    if (!claims || !install) return send(res, 401, { error: "unauthorized" });
    if (!isAdmin(claims))
      return send(res, 403, { error: "owners and admins only" });
    if (req.method === "POST" && url.pathname === "/api/billable-sweep") {
      const body = await readJson(req);
      const { from, to, userIds } = body ?? {};
      if (
        !isDay(from) ||
        !isDay(to) ||
        from > to ||
        !Array.isArray(userIds) ||
        !userIds.every((id) => typeof id === "string")
      )
        return send(res, 400, {
          error: "send from, to (YYYY-MM-DD) and userIds",
        });
      // Only the admin's Clockify profile names their time zone. No token does.
      const users = await all(install, "{ws}/users");
      const admin = users.find((user) => user.id === claims.user);
      const zone = admin?.settings?.timeZone || "UTC";
      const next = new Date(Date.parse(to + "T00:00:00Z") + 86_400_000)
        .toISOString()
        .slice(0, 10);
      const jobId = randomUUID();
      jobs.set(jobId, {
        workspaceId: install.workspaceId,
        status: "running",
        changed: 0,
      });
      void sweep(
        install,
        jobId,
        [...new Set(userIds)],
        startOfDay(from, zone),
        startOfDay(next, zone),
      );
      return send(res, 202, { jobId });
    }
    if (req.method === "GET") {
      const job = jobs.get(url.pathname.slice("/api/billable-sweep/".length));
      if (!job || job.workspaceId !== install.workspaceId)
        return send(res, 404, { error: "no such job" });
      return send(res, 200, { status: job.status, changed: job.changed });
    }
  }
  send(res, 404, { error: "not found" });
});
