// Team hours board: how much time each person has tracked. The add-on keeps the entries, so the board asks Clockify
// nothing. Raw Clockify API, Node standard library only.
import {
  all,
  api,
  baseUrl,
  type Install,
  load,
  readJson,
  save,
  send,
  serve,
  verifyToken,
} from "./lib.js";

const KEY = "team-hours-board";
const EVENTS = [
  "NEW_TIME_ENTRY",
  "TIMER_STOPPED",
  "TIME_ENTRY_UPDATED",
  "TIME_ENTRY_DELETED",
];
const RELOAD_MS = 3_600_000;
const NEW_ENTRY_READS = 3;
const manifest = {
  schemaVersion: "1.3",
  key: KEY,
  name: "Team hours board",
  baseUrl: baseUrl(),
  minimalSubscriptionPlan: "ALL",
  scopes: ["TIME_ENTRY_READ", "USER_READ"],
  lifecycle: [
    { type: "INSTALLED", path: "/lifecycle/installed" },
    { type: "DELETED", path: "/lifecycle/deleted" },
  ],
  webhooks: EVENTS.map((event) => ({ event, path: "/webhooks/entry" })),
  components: [
    {
      type: "sidebar",
      accessLevel: "EVERYONE",
      path: "/",
      label: "Team hours",
    },
  ],
};

/** An entry as Clockify showed it to read number `read`. It has no seconds while it runs and after it is deleted. */
type Row = { userId: string; seconds: number | null; read: number };
type Board = {
  install: Install;
  names: Record<string, string>;
  rows: Record<string, Row>;
};
const store = load<{ reads: number; boards: Record<string, Board> }>({
  reads: 0,
  boards: {},
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Keep what a read showed, unless a read that started later is there. So a late answer changes nothing. */
function keep(board: Board, id: string, read: number, entry: any) {
  const known = board.rows[id];
  if (known && known.read > read) return;
  const { start, end } = entry?.timeInterval ?? {};
  board.rows[id] = {
    userId: entry?.userId ?? known?.userId ?? "",
    seconds: start && end ? (Date.parse(end) - Date.parse(start)) / 1000 : null,
    read,
  };
}

/** Read one entry and keep it. A webhook only says that it changed: its body can be older than what the board has. */
async function refresh(board: Board, id: string, isNew = false) {
  for (let left = isNew ? NEW_ENTRY_READS : 1; left > 0; left--) {
    const read = ++store.reads;
    let entry;
    try {
      entry = (await api(board.install, "GET", `{ws}/time-entries/${id}`)).body;
    } catch (error) {
      // Clockify's answer for an entry that is not there.
      if (!String(error).includes("doesn't belong to Workspace")) throw error;
    }
    keep(board, id, read, entry);
    save(store);
    if (entry) return;
    // Clockify can show a new entry a moment after its event.
    if (left > 1) await sleep(1000);
  }
}

/** Read every entry of every person. What a webhook has read since the start is newer and stays. */
async function reload(board: Board) {
  const read = ++store.reads;
  const listed = new Set<string>();
  for (const { id: userId, name } of await all(board.install, "{ws}/users")) {
    board.names[userId] = name;
    const path = `{ws}/user/${userId}/time-entries`;
    for (const entry of await all(board.install, path)) {
      listed.add(entry.id);
      keep(board, entry.id, read, entry);
    }
  }
  save(store);
  // Deleted, or on a page that moved while the list was read, or of a person who left the workspace: ask for it.
  for (const [id, row] of Object.entries(board.rows)) {
    if (row.read > read || listed.has(id)) continue;
    if (row.seconds === null) delete board.rows[id];
    else await refresh(board, id);
  }
}

/** Reload the board now and every hour, until its installation ends. A failed one runs again after a pause. */
async function keepRight(workspaceId: string, board: Board) {
  for (let pause = 1000; store.boards[workspaceId] === board;)
    try {
      await reload(board);
      pause = 1000;
      await sleep(RELOAD_MS);
    } catch (error) {
      console.error(error);
      await sleep(pause);
      pause = Math.min(pause * 2, RELOAD_MS);
    }
}
for (const [workspaceId, board] of Object.entries(store.boards))
  void keepRight(workspaceId, board);

function people({ rows }: Board) {
  const sums = new Map<
    string,
    { userId: string; entries: number; seconds: number }
  >();
  for (const { userId, seconds } of Object.values(rows)) {
    if (seconds === null) continue;
    const sum = sums.get(userId) ?? { userId, entries: 0, seconds: 0 };
    sum.entries += 1;
    sum.seconds += seconds;
    sums.set(userId, sum);
  }
  return [...sums.values()].sort((a, b) => (a.userId < b.userId ? -1 : 1));
}

const page = ({ names }: Board) => `<!doctype html><meta charset="utf-8">
<title>Team hours</title>
<table><thead><tr><th>Person<th>Entries<th>Hours</thead><tbody id="people"></tbody></table>
<script>
const names = ${JSON.stringify(names).replaceAll("<", "\\u003c")};
const token = new URLSearchParams(location.search).get("auth_token");
async function show() {
  const r = await fetch("api/team-hours", { headers: { "x-addon-token": token } });
  if (r.ok)
    document.getElementById("people").replaceChildren(
      ...(await r.json()).people.map(({ userId, entries, seconds }) => {
        const row = document.createElement("tr");
        for (const text of [names[userId] ?? userId, entries, (seconds / 3600).toFixed(2)])
          row.append(Object.assign(document.createElement("td"), { textContent: text }));
        return row;
      }),
    );
}
show();
setInterval(show, 5000);
</script>`;

/** The board of the workspace that a viewer's token names, or undefined. */
function boardOf(token: string | string[] | null | undefined) {
  const claims = verifyToken(String(token), KEY);
  return claims ? store.boards[claims.workspaceId] : undefined;
}

serve(async (req, res, url) => {
  if (req.method === "GET" && url.pathname === "/manifest")
    return send(res, 200, manifest);
  if (req.method === "GET" && url.pathname === "/") {
    const board = boardOf(url.searchParams.get("auth_token"));
    if (!board) return send(res, 401, { error: "unauthorized" });
    return send(res, 200, page(board), "text/html; charset=utf-8");
  }
  if (req.method === "GET" && url.pathname === "/api/team-hours") {
    const board = boardOf(req.headers["x-addon-token"]);
    if (!board) return send(res, 401, { error: "unauthorized" });
    return send(res, 200, { people: people(board) });
  }
  if (req.method === "POST" && url.pathname.startsWith("/lifecycle/")) {
    const claims = verifyToken(
      req.headers["x-addon-lifecycle-token"] as string,
      KEY,
    );
    const body = await readJson(req);
    if (!claims) return send(res, 401, { error: "invalid lifecycle token" });
    const workspaceId = body.workspaceId ?? claims.workspaceId;
    if (url.pathname === "/lifecycle/installed") {
      const board: Board = {
        install: {
          workspaceId,
          authToken: body.authToken,
          apiUrl: body.apiUrl,
          webhookTokens: (body.webhooks ?? []).map(
            (hook: any) => hook.authToken,
          ),
        },
        names: {},
        rows: {},
      };
      store.boards[workspaceId] = board;
      void keepRight(workspaceId, board);
    } else if (url.pathname === "/lifecycle/deleted")
      delete store.boards[workspaceId];
    save(store);
    return send(res, 200, {});
  }
  if (req.method === "POST" && url.pathname === "/webhooks/entry") {
    const signature = req.headers["clockify-signature"] as string;
    const board = boardOf(signature);
    const { id } = await readJson(req);
    if (!board?.install.webhookTokens.includes(signature))
      return send(res, 401, { error: "unknown signature" });
    const event = String(req.headers["clockify-webhook-event-type"]);
    if (!EVENTS.includes(event) || typeof id !== "string")
      return send(res, 400, { error: "unexpected event" });
    await refresh(board, id, event === "NEW_TIME_ENTRY");
    return send(res, 200, {});
  }
  send(res, 404, { error: "not found" });
});
