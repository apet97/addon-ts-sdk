import { defineInstallationTable } from "../../src/stores/sql";
import type { AddonStores } from "../../src/define";

defineInstallationTable({
  name: "app_settings",
  columnsSql: "choice TEXT",
  primaryKeySql: "workspace_id, addon_id",
});

async function _settings(stores: AddonStores) {
  const ids = { workspaceId: "W", addonId: "A" };
  const snapshot = await stores.settings.load(ids.workspaceId, ids.addonId);
  if (!snapshot) return;
  const update = { ...ids, expectedRevision: snapshot.revision, values: { days: 7 } };
  await stores.settings.save({ ...update, expectedGeneration: snapshot.generation });
  // @ts-expect-error Revision one can belong to a replacement installation.
  await stores.settings.save(update);
  // @ts-expect-error The initial write also needs the installation generation.
  await stores.settings.save({ ...update, expectedRevision: 0 });
  // @ts-expect-error A loaded generation is read-only.
  snapshot.generation = "changed";
}
