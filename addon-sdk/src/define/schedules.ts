import type { JobCompletion, JobRefusal } from "../jobs/runner";
import { sql, sqlText, type SqlDatabase } from "../stores/sql";
import { AddonDefinitionError } from "./common";
import type { Machine } from "./job-machines";
import type { AddonJobs } from "./jobs";

/** How often a scheduled job starts for each active installation. */
export type JobPeriod = "hour" | "day";

/** The length of each job period. */
export const JOB_PERIOD_MS: Readonly<Record<JobPeriod, number>> = {
  hour: 3_600_000,
  day: 86_400_000,
};

/** How often the Node runtime checks for due scheduled jobs. A Worker uses its cron trigger. */
export const SCHEDULE_TICK_MS = 300_000;

const INSTALLATION_PAGE_SIZE = 100;

type Identity = { readonly workspaceId: string; readonly addonId: string };

/** The result of one scheduled job for one installation. */
export type ScheduleOutcome = Identity & { readonly job: string } & (
    | { readonly status: "started"; readonly completion: Promise<JobCompletion<unknown>> }
    | { readonly status: "skipped"; readonly reason: "not-due" | "running" | "started-elsewhere" }
    | { readonly status: "refused"; readonly reason: JobRefusal["reason"] }
  );

/** A scheduled job runs again after it ends, so its start kind must leave each final state. */
export function checkSchedule(machine: Omit<Machine, "table">) {
  const { name, spec, source, kind } = machine;
  const every: unknown = spec.every;
  if (every === undefined) return;
  if (every !== "hour" && every !== "day")
    throw new AddonDefinitionError(`Job ${name}: use hour or day for every.`);
  if (typeof spec.run !== "function")
    throw new AddonDefinitionError(`Job ${name}: a scheduled job needs its run method.`);
  const start = source.kinds[kind];
  const ends = new Set([source.initial, start.succeeded, start.failed, start.interrupted]);
  const missing = [...ends].filter((state) => !start.from.includes(state));
  if (missing.length)
    throw new AddonDefinitionError(
      `Job ${name}: kind ${kind} must also start from ${missing.join(", ")} to run on a schedule.`,
    );
}

async function* activeInstallations(db: SqlDatabase): AsyncGenerator<Identity> {
  let last: Identity | undefined;
  for (;;) {
    const after = last ? " AND (workspace_id > ? OR (workspace_id = ? AND addon_id > ?))" : "";
    const rows = await db.run(
      sql(
        `SELECT workspace_id, addon_id FROM clockify_installations
         WHERE status = 'ACTIVE'${after} ORDER BY workspace_id, addon_id LIMIT ?`,
        last
          ? [last.workspaceId, last.workspaceId, last.addonId, INSTALLATION_PAGE_SIZE]
          : [INSTALLATION_PAGE_SIZE],
      ),
    );
    for (const row of rows) {
      last = {
        workspaceId: sqlText(row.workspace_id, "workspace_id"),
        addonId: sqlText(row.addon_id, "addon_id"),
      };
      yield last;
    }
    if (rows.length < INSTALLATION_PAGE_SIZE) return;
  }
}

/**
 * Start each due scheduled job once. A scheduled run uses the job name as its subject ID and
 * expects the revision it judged due, so processes that share a store start it once per period.
 */
export async function runSchedules(
  db: SqlDatabase | undefined,
  machines: readonly Machine[],
  jobsFor: (identity: Identity) => AddonJobs,
  now: number,
): Promise<ScheduleOutcome[]> {
  const scheduled = machines.flatMap(({ name, spec }) =>
    spec.every ? [{ name, period: JOB_PERIOD_MS[spec.every] }] : [],
  );
  const outcomes: ScheduleOutcome[] = [];
  if (!db || !scheduled.length) return outcomes;
  for await (const identity of activeInstallations(db)) {
    const jobs = jobsFor(identity);
    for (const { name, period } of scheduled) {
      const at = { ...identity, job: name };
      const subject = await jobs.status(name);
      if (subject?.status === "running") {
        outcomes.push({ ...at, status: "skipped", reason: "running" });
        continue;
      }
      if (subject && now - subject.updatedAt < period) {
        outcomes.push({ ...at, status: "skipped", reason: "not-due" });
        continue;
      }
      const started = await jobs.start(name, {
        subjectId: name,
        expectedRevision: subject?.revision ?? 0,
      });
      if (started.status === "started")
        outcomes.push({ ...at, status: "started", completion: started.completion });
      else if (started.reason === "conflict" || started.reason === "already-running")
        outcomes.push({ ...at, status: "skipped", reason: "started-elsewhere" });
      else outcomes.push({ ...at, status: "refused", reason: started.reason });
    }
  }
  return outcomes;
}
