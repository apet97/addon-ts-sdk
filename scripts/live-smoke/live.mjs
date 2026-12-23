// The stage of a live run: the add-on behind the named tunnel, and a person who installs and uninstalls it by hand.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { outsideReceiver } from "@apet97/clockify-addon-sdk/testing";
import { startAddonTunnel } from "create-clockify-addon";
import { postgresSchema, readExample, storeOf } from "./host.mjs";
import { until } from "./until.mjs";

const MINUTE = 60_000;
export const developerApi = "https://developer.clockify.me/api/v1";

export async function liveStage(
  example,
  { hostname, workspaceId, key, onRequest },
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
  const store = storeOf(spec.store, schema?.url ?? file);
  // A run that failed leaves the add-on installed.
  const leftover =
    (schema || existsSync(file)) &&
    (await store.rows()).some(([table]) => table === "clockify_installations");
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
  const tunnel = await startAddonTunnel({
    directory,
    hostname,
    env: {
      ...env,
      ...outside?.variables,
      ...(schema && { DATABASE_URL: schema.url }),
    },
    onRequest(request) {
      events.push(request);
      onRequest(request);
    },
  }).catch(async (error) => {
    await outside?.close();
    throw error;
  });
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
          `\nAn earlier run left ${spec.name} installed. Uninstall it: Settings > Integrations & add-ons, in the menu of its row.\nIf it is not in that list, stop this script and delete ${schema ? "the schema live_smoke of the database" : file}.\n`,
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
    /** The timer of the add-on looks at its schedules every five minutes. Nobody hurries it. */
    check: async () => undefined,
    async close() {
      await tunnel.close();
      await outside?.close();
      if (removed) await schema?.drop();
    },
  };
}
