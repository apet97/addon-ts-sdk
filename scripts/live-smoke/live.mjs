// The stage of a live run: the add-on behind the named tunnel, and a person who installs and uninstalls it by hand.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { outsideReceiver } from "@apet97/clockify-addon-sdk/testing";
import { startAddonTunnel } from "create-clockify-addon";
import {
  host,
  postgresSchema,
  readExample,
  storeOf,
  WITHHELD,
} from "./host.mjs";
import { until } from "./until.mjs";

const MINUTE = 60_000;
export const developerApi = "https://developer.clockify.me/api/v1";

export async function liveStage(
  example,
  { hostname, workspaceId, key, onRequest, ownEntriesOnly },
) {
  const project = await readExample(example);
  const { directory, spec } = project;
  const data = join(homedir(), ".clockify-addon-tunnel", spec.key);
  // The add-on gets neither the key of the person nor the ID of the workspace.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.startsWith("CLOCKIFY_DEV_"),
    ),
  );
  const schema =
    spec.store === "postgres"
      ? await postgresSchema(
          env.DATABASE_URL ?? "postgres://localhost:5432/addon_test",
          "live_smoke",
        )
      : undefined;
  const file = join(data, "addon.sqlite");
  const outside =
    spec.outside && (await outsideReceiver(spec.outside, spec.variables));
  const events = [];
  /** Waits for a lifecycle event of Clockify. A request with a wrong signature (verified false) is not one. */
  const lifecycle = (path) =>
    until(() => {
      const request = events.find(
        (one) => one.path === path && one.verified !== false,
      );
      if (request?.status >= 300)
        throw new Error(`The add-on answered ${request.status} to ${path}.`);
      return request;
    }, 15 * MINUTE);
  // `npm start` cannot run a Worker, and it gives an add-on every event.
  let hosted;
  const inThisProcess = spec.runtime === "worker" || ownEntriesOnly;
  const tunnel = await startAddonTunnel({
    directory,
    hostname,
    env: {
      ...env,
      ...outside?.variables,
      ...(schema && { DATABASE_URL: schema.url }),
    },
    ...(inThisProcess && {
      serveAddon: async (own) =>
        (hosted = await host(project, {
          env: own,
          fetch,
          folder: join(data, "d1"),
          ownEntriesOnly,
        })),
    }),
    onRequest(request) {
      if (request.status === WITHHELD) return;
      events.push(request);
      onRequest(request);
    },
  }).catch(async (error) => {
    await outside?.close();
    throw error;
  });
  const store = storeOf(spec.store, hosted?.d1 ?? schema?.url ?? file);
  // A run that failed leaves the add-on installed.
  const leftover = (await store.rows()).some(
    ([table]) => table === "clockify_installations",
  );
  let removed = false;
  return {
    project,
    url: tunnel.url,
    api: developerApi,
    environment: "developer.clockify.me",
    workspaceId,
    key,
    outside,
    fetch,
    visit: fetch,
    async install() {
      if (leftover) {
        console.log(
          `\nAn earlier run left ${spec.name} installed. Uninstall it: Settings > Integrations & add-ons, in the menu of its row.\nIf it is not in that list, stop this script and delete ${schema ? "the schema live_smoke of the database" : hosted?.d1 ? join(data, "d1") : file}.\n`,
        );
        await lifecycle("/lifecycle/deleted");
        events.length = 0;
      }
      console.log(
        `\nInstall ${spec.name} in the developer workspace: Settings > Integrations & add-ons > Link:\n${tunnel.manifestUrl}\n`,
      );
      await lifecycle("/lifecycle/installed");
    },
    async uninstall() {
      console.log(
        `\nUninstall ${spec.name}: Settings > Integrations & add-ons, in the menu of its row.\n`,
      );
      await lifecycle("/lifecycle/deleted");
      removed = true;
    },
    installation: async () =>
      store.installation(
        workspaceId,
        (await readFile(join(data, "addon-key"), "utf8")).trim(),
      ),
    rows: store.rows,
    jobs: store.jobs,
    /** The timer of an add-on on Node looks at its schedules every five minutes. A Worker has no timer here. */
    check: async (at) => hosted?.d1 && hosted.check(at),
    async close() {
      await tunnel.close();
      await outside?.close();
      if (removed) await schema?.drop();
    },
  };
}
