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

async function ensureTags(install: Install, names: string[]) {
  const existing = await all(install, "{ws}/tags");
  const byName = new Map(existing.map((tag) => [normal(tag.name ?? ""), tag]));
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    const tag = byName.get(normal(name));
    if (tag && !tag.archived) continue;
    if (tag) {
      await api(install, "PUT", `{ws}/tags/${tag.id}`, {
        name: tag.name,
        archived: false,
      });
      tag.archived = false;
      continue;
    }
    const created = (await api(install, "POST", "{ws}/tags", { name })).body;
    byName.set(normal(name), created ?? { name, archived: false });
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
      await queue(workspaceId, () => ensureTags(install, STANDARD));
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
