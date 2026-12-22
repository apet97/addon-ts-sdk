// Standard tags: on install, and whenever the settings change, make sure the workspace has our
// standard tags and any extra ones from the settings. Raw Clockify API, Node standard library only.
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
  writeOnce,
} from "./lib.js";

const KEY = "standard-tags";
const STANDARD = ["Billable-Review", "Overtime", "On-call", "Travel"];
const manifest = {
  schemaVersion: "1.3",
  key: KEY,
  name: "Standard tags",
  baseUrl: baseUrl(),
  minimalSubscriptionPlan: "ALL",
  scopes: ["TAG_READ", "TAG_WRITE"],
  lifecycle: [
    { type: "INSTALLED", path: "/lifecycle/installed" },
    { type: "SETTINGS_UPDATED", path: "/lifecycle/settings" },
    { type: "DELETED", path: "/lifecycle/deleted" },
  ],
  webhooks: [],
  components: [],
  settings: {
    tabs: [
      {
        id: "tags",
        name: "Tags",
        settings: [
          {
            id: "extra-tags",
            name: "Extra tags (comma separated)",
            type: "TXT",
            value: "",
            required: false,
            accessLevel: "ADMINS",
          },
        ],
      },
    ],
  },
};

const store = load<{ installs: Record<string, Install> }>({ installs: {} });
const normal = (name: string) => name.trim().toLowerCase();
const running = new Map<string, Promise<void>>();

const PASSES = 5;

/**
 * A write answered 429 or 5xx may have been applied, so it is never resent as such. Each pass reads
 * the tags again and writes only what is still missing or archived. A tag that a person renamed since
 * then is not ours any more, so an archived one is read again directly before its write.
 */
async function ensureTags(install: Install, names: string[]) {
  const wanted = new Map<string, string>();
  for (const name of names.map((item) => item.trim()).filter(Boolean))
    if (!wanted.has(normal(name))) wanted.set(normal(name), name);
  const todo = async () => {
    const byName = new Map<string, any>();
    for (const tag of await all(install, "{ws}/tags"))
      byName.set(normal(tag.name ?? ""), tag);
    return [...wanted]
      .map(([key, name]) => ({ name, tag: byName.get(key) }))
      .filter(({ tag }) => !tag || tag.archived);
  };
  let left = await todo();
  for (let pass = 1; left.length && pass <= PASSES; pass++) {
    for (const { name, tag } of left) {
      if (!tag) {
        await writeOnce(() => api(install, "POST", "{ws}/tags", { name }));
        continue;
      }
      const path = `{ws}/tags/${tag.id}`;
      const current = (await api(install, "GET", path)).body;
      if (current.archived && normal(current.name) === normal(name))
        await writeOnce(() =>
          api(install, "PUT", path, { name: current.name, archived: false }),
        );
    }
    left = await todo();
  }
  if (left.length) throw new Error(`${left.length} tags are still missing.`);
}

/** Wait until Clockify accepts the token of a new installation, for at most a minute. */
async function activated(install: Install) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      await api(install, "GET", "{ws}/tags?page=1&page-size=1");
      return;
    } catch (error) {
      if (!String(error).includes("answered 401") || Date.now() > deadline)
        throw error;
      await new Promise((done) => setTimeout(done, 500));
    }
  }
}

/** One run at a time per workspace, so repeated events cannot create the same tag twice. */
function queue(workspaceId: string, job: () => Promise<void>) {
  const next = (running.get(workspaceId) ?? Promise.resolve()).then(job, job);
  running.set(
    workspaceId,
    next.catch(() => {}),
  );
  return next;
}

const extraOf = (settings: any[]) =>
  String(
    (settings ?? []).find((setting) => setting?.id === "extra-tags")?.value ??
      "",
  )
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);

serve(async (req, res, url) => {
  if (req.method === "GET" && url.pathname === "/manifest")
    return send(res, 200, manifest);
  if (req.method === "POST" && url.pathname.startsWith("/lifecycle/")) {
    const claims = verifyToken(
      req.headers["x-addon-lifecycle-token"] as string,
      KEY,
    );
    const body = await readJson(req);
    if (!claims) return send(res, 401, { error: "invalid lifecycle token" });
    const workspaceId = body.workspaceId ?? claims.workspaceId;
    if (url.pathname === "/lifecycle/installed") {
      const install = {
        workspaceId,
        authToken: body.authToken,
        apiUrl: body.apiUrl,
        webhookTokens: [],
      };
      store.installs[workspaceId] = install;
      save(store);
      // Clockify refuses the token until this request is answered, so answer first.
      send(res, 200, {});
      queue(workspaceId, async () => {
        await activated(install);
        await ensureTags(install, STANDARD);
      }).catch(console.error);
      return;
    } else if (url.pathname === "/lifecycle/settings") {
      const install = store.installs[workspaceId];
      if (install)
        await queue(workspaceId, () =>
          ensureTags(install, [...STANDARD, ...extraOf(body.settings)]),
        );
    } else if (url.pathname === "/lifecycle/deleted") {
      delete store.installs[workspaceId];
      save(store);
    }
    return send(res, 200, {});
  }
  send(res, 404, { error: "not found" });
});
