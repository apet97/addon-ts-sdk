import type { EntryRow } from "../define/projection-rules";
import { scopeNow, type DeclaredProjection } from "../define/projections";
import type { InvariantWorld } from "./invariants";

/**
 * The rule that `checkInvariants` adds for each projection the add-on declares: once the world is quiet and the
 * reconcile job has run, the projection's table equals the time entries that Clockify holds.
 */
export const INVARIANT_PROJECTION = "a projection equals Clockify's time entries";

/** Scheduled runs to wait for a reconcile that succeeds. */
const RECONCILE_ATTEMPTS = 5;
/** Differences that one failure message names. */
const SHOWN = 3;

/** A time entry as the twin holds it. */
interface TwinEntry {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly projectId?: string | null;
  readonly taskId?: string | null;
  readonly billable?: boolean;
  readonly description?: string | null;
  readonly timeInterval: { readonly start: string; readonly end?: string | null };
}

/**
 * Make the world quiet for the projections: drop the faults that are still queued, then let scheduled hours pass until
 * the reconcile job of each projection has succeeded once. Returns a message when one did not.
 *
 * The faults go first because the rule is about a quiet world. A fault that the add-on cannot see, such as a short
 * page that loses rows, makes one reconcile wrong and the next one right.
 */
export async function reconcileProjections(
  world: InvariantWorld,
  projections: readonly DeclaredProjection[],
): Promise<string | undefined> {
  const dropped = world.clock.clearFaults?.(() => true) ?? 0;
  if (dropped) world.note(`quiet: ${dropped} queued fault(s) dropped`);
  const waiting = new Set(projections.map(({ job }) => job));
  for (let attempt = 0; attempt < RECONCILE_ATTEMPTS && waiting.size; attempt++) {
    const outcomes = (await world.runSchedules()).filter(({ job }) => waiting.has(job));
    world.note(`reconcile of projections: ${JSON.stringify(outcomes)}`);
    for (const { job, status } of outcomes) if (status === "succeeded") waiting.delete(job);
  }
  return waiting.size
    ? `The job ${[...waiting].join(", ")} did not succeed in ${RECONCILE_ATTEMPTS} scheduled runs.`
    : undefined;
}

/** The row that a projection must hold for a twin entry. It does not use the projection's own parser. */
function expectedRow(entry: TwinEntry, projection: DeclaredProjection): EntryRow {
  const { fields } = projection;
  const { start, end } = entry.timeInterval;
  return {
    id: entry.id,
    userId: entry.userId,
    startedAt: Date.parse(start),
    endedAt: end ? Date.parse(end) : null,
    ...(fields.includes("projectId") && { projectId: entry.projectId || null }),
    ...(fields.includes("taskId") && { taskId: entry.taskId || null }),
    ...(fields.includes("billable") && { billable: entry.billable === true }),
    ...(fields.includes("description") && { description: entry.description ?? "" }),
  };
}

const equal = (row: EntryRow, expected: EntryRow) =>
  Object.keys(row).length === Object.keys(expected).length &&
  (Object.keys(expected) as (keyof EntryRow)[]).every((key) => row[key] === expected[key]);

/**
 * Compare a projection's table with the twin's entries. Returns a message that names the first differences, or
 * undefined when the two are equal. An entry of a user who left the workspace is not compared: no list names it.
 */
export async function projectionDifference(
  world: InvariantWorld,
  projection: DeclaredProjection,
): Promise<string | undefined> {
  const members = new Set((world.clock.state.users as { id: string }[]).map(({ id }) => id));
  const scope = scopeNow(projection, world.now());
  // Every entry that the projection may hold. With a window, an older row can stay until the next reconcile.
  const allowed = new Map(
    (world.clock.state.entries as TwinEntry[])
      .filter(
        (entry) =>
          entry.workspaceId === world.workspaceId && (scope.running || entry.timeInterval.end),
      )
      .map((entry) => [entry.id, expectedRow(entry, projection)]),
  );
  const rows = new Map((await projection.rows(world)).map((row) => [row.id, row]));
  const differences: string[] = [];
  for (const [id, row] of rows) {
    if (!members.has(row.userId)) continue;
    const expected = allowed.get(id);
    if (!expected) differences.push(`it holds entry ${id}, which Clockify does not have`);
    else if (!equal(row, expected))
      differences.push(
        `it holds ${JSON.stringify(row)}, but Clockify has ${JSON.stringify(expected)}`,
      );
  }
  for (const [id, expected] of allowed)
    if (
      members.has(expected.userId) &&
      (scope.from === undefined || expected.startedAt >= scope.from) &&
      !rows.has(id)
    )
      differences.push(`it lacks entry ${id}, which Clockify has`);
  if (!differences.length) return;
  const more = differences.length - SHOWN;
  return `Projection ${projection.name} differs from Clockify: ${differences.slice(0, SHOWN).join("; ")}${more > 0 ? `; and ${more} more` : ""}.`;
}
