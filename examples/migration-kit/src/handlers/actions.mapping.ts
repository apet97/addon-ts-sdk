import type { ActionHandler } from "../generated/handlers.js";
import {
  MigrationChanged,
  openMigration,
  saveMigration,
} from "../lib/store.js";

function record(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const entries = Object.entries(value);
  return entries.every(([, item]) => typeof item === "string")
    ? (Object.fromEntries(entries) as Record<string, string>)
    : undefined;
}

/**
 * Save the mapping of the migration that the page shows. It is refused once the import has started (MAPPING_LOCKED), and
 * when someone read another source (MIGRATION_CHANGED) or saved another mapping (MAPPING_CHANGED) after the page opened.
 */
const handler: ActionHandler<"actions.mapping"> = async (ctx) => {
  let sent: Record<string, unknown>;
  try {
    // Object() because JSON can also be null, a number or a text.
    sent = Object(JSON.parse(ctx.body.mapping)) as Record<string, unknown>;
  } catch {
    return {
      status: "refused",
      code: "MAPPING_INVALID",
      message: "The mapping is not JSON.",
    };
  }
  const people = record(sent.people);
  const projects = record(sent.projects);
  if (!people || !projects || typeof sent.revision !== "number")
    return {
      status: "refused",
      code: "MAPPING_INVALID",
      message: "Send the revision, people and projects of the mapping.",
    };
  const item = await openMigration(ctx.storage);
  if (!item)
    return {
      status: "refused",
      code: "NO_MIGRATION",
      message: "Read a source first.",
    };
  const migration = item.value;
  if (migration.id !== ctx.body.migrationId)
    return {
      status: "refused",
      code: "MIGRATION_CHANGED",
      message:
        "The mapping was not saved. Someone read another source after you opened this page. Open the page again.",
    };
  if (migration.locked)
    return {
      status: "refused",
      code: "MAPPING_LOCKED",
      message: "The mapping is locked because the import has started.",
      mapping: migration.mapping,
    };
  if (sent.revision !== migration.mapping.revision)
    return {
      status: "refused",
      code: "MAPPING_CHANGED",
      message:
        "Someone else saved the mapping. Check the saved mapping and save again.",
      mapping: migration.mapping,
    };
  const mapping = {
    revision: migration.mapping.revision + 1,
    people,
    projects,
  };
  try {
    await saveMigration(
      ctx.storage,
      { ...migration, mapping, status: "read", preview: undefined },
      item.revision,
    );
  } catch (error) {
    if (!(error instanceof MigrationChanged)) throw error;
    return {
      status: "refused",
      code: "MAPPING_CHANGED",
      message:
        "Someone else saved the mapping. Check the saved mapping and save again.",
    };
  }
  return { status: "saved", mapping };
};
export default handler;
