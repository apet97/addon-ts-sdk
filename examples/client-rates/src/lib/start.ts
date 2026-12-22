import type { SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";
import type { Context } from "../generated/context.js";
import { askForRun } from "./store.js";

/** Start a run, or let the open one work once more. Returns the end of a message to the admin. */
export async function startRun(
  db: SqlDatabase,
  workspaceId: string,
  jobs: Context["webhooks.changes"]["jobs"],
): Promise<string> {
  await askForRun(db, workspaceId);
  const { status } = await jobs.start("sync", { subjectId: "sync" });
  return status === "started"
    ? "The add-on writes to the projects now."
    : "A run is open and takes this in, or the next one does within an hour.";
}
