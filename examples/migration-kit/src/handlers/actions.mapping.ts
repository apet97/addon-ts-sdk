import type { ActionHandler } from "../generated/handlers.js";
import { formBody } from "../lib/form.js";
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
 * Save the mapping. A mapping is refused once the import has started (MAPPING_LOCKED), and when someone saved another
 * one since the revision the request names (MAPPING_CHANGED). The page sends the mapping as JSON text in `mapping`.
 */
const handler: ActionHandler<"actions.mapping"> = async (ctx) => {
  let body = formBody(ctx.body);
  if (typeof body.mapping === "string") {
    try {
      body = JSON.parse(body.mapping) as Record<string, unknown>;
    } catch {
      return {
        status: "refused",
        code: "MAPPING_INVALID",
        message: "The mapping is not JSON.",
      };
    }
  }
  const people = record(body.people);
  const projects = record(body.projects);
  if (!people || !projects || typeof body.revision !== "number")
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
  if (migration.locked)
    return {
      status: "refused",
      code: "MAPPING_LOCKED",
      message: "The mapping is locked because the import has started.",
      mapping: migration.mapping,
    };
  if (body.revision !== migration.mapping.revision)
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
