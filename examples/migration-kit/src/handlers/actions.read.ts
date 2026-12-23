import type { ActionHandler } from "../generated/handlers.js";
import { csvAdapter } from "../lib/adapters/csv.js";
import { harvestAdapter } from "../lib/adapters/harvest.js";
import { failureOf, readProjects, readUsers } from "../lib/clockify.js";
import { formBody } from "../lib/form.js";
import { suggest } from "../lib/plan.js";
import { isRefusal, type SourceSnapshot } from "../lib/source.js";
import {
  closeMigration,
  openMigration,
  saveMigration,
  storeSnapshot,
  MigrationChanged,
} from "../lib/store.js";

const text = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * Read a source into a new migration. A body with `csv` reads a CSV file; a body with `token` reads Harvest. The
 * Harvest token is used for this read only and is never stored or logged.
 */
const handler: ActionHandler<"actions.read"> = async (ctx) => {
  const body = formBody(ctx.body);
  const timeZone = text(body.timeZone) || "UTC";
  const open = await openMigration(ctx.storage);
  if (open && !["read", "previewed"].includes(open.value.status))
    return {
      status: "refused",
      code: "MIGRATION_OPEN",
      message:
        "A migration has started. Finish or close it before reading again.",
    };
  let snapshot: SourceSnapshot;
  try {
    const read =
      typeof body.csv === "string"
        ? await csvAdapter.read({
            csv: body.csv,
            account: text(body.account),
            timeZone,
          })
        : await harvestAdapter(ctx.outside.harvest).read({
            token: text(body.token),
            accountId: text(body.accountId),
            timeZone,
            ...(text(body.from) && { from: text(body.from) }),
            ...(text(body.to) && { to: text(body.to) }),
            now: ctx.now(),
          });
    if (isRefusal(read))
      return { status: "refused", code: read.refused, message: read.message };
    snapshot = read;
    const [users, projects] = await Promise.all([
      readUsers(ctx.clockify),
      readProjects(ctx.clockify),
    ]);
    const suggested = suggest(
      snapshot.people,
      snapshot.projects,
      users,
      projects,
    );
    const kept = open?.value.mapping;
    const mapping = {
      revision: 0,
      people: {
        ...suggested.people,
        ...Object.fromEntries(
          Object.entries(kept?.people ?? {}).filter(([id]) =>
            snapshot.people.some((person) => person.id === id),
          ),
        ),
      },
      projects: {
        ...suggested.projects,
        ...Object.fromEntries(
          Object.entries(kept?.projects ?? {}).filter(
            ([id, choice]) =>
              snapshot.projects.some((project) => project.id === id) &&
              projects.some(
                (project) => project.id === choice && !project.archived,
              ),
          ),
        ),
      },
    };
    const id = crypto.randomUUID();
    const stored = await storeSnapshot(ctx.storage, id, snapshot);
    if (open && !(await closeMigration(ctx.storage, open, "READ_AGAIN")))
      throw new MigrationChanged();
    await saveMigration(
      ctx.storage,
      {
        id,
        source: snapshot.source,
        accountId: snapshot.accountId,
        createdAt: ctx.now(),
        snapshotHash: stored.hash,
        chunks: stored.chunks,
        status: "read",
        mapping,
        locked: false,
      },
      0,
    );
    return {
      status: "read",
      message: `${snapshot.entries.length} rows are read. ${snapshot.skipped.length ? `${snapshot.skipped.length} rows are left out; the page names them.` : "No row is left out."}`,
      migrationId: id,
      source: snapshot.source,
      entries: snapshot.entries.length,
      skipped: snapshot.skipped.length,
      people: snapshot.people,
      projects: snapshot.projects,
      mapping,
    };
  } catch (error) {
    if (error instanceof MigrationChanged)
      return {
        status: "refused",
        code: "MIGRATION_CHANGED",
        message: "Someone else changed the migration. Open the page again.",
      };
    const failure = await failureOf(error);
    if (!failure) throw error;
    return { status: "failed", ...failure };
  }
};
export default handler;
